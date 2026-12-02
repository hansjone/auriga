package auriga.workspace.app;

import static auriga.workspace.persistence.WorkspaceStore.*;

import auriga.contracts.node.v1.*;
import auriga.workspace.domain.NodeDeliveryPolicy;
import auriga.workspace.persistence.WorkspaceStore;
import java.time.*;
import java.util.*;

/** Durable command attempts and results. Called inside the session's fenced tenant transaction. */
public final class NodeDeliveries {
  public record Delivery(
      UUID id,
      UUID instance,
      String kind,
      long generation,
      int attempt,
      Instant deadline,
      SessionResponse message) {}

  private final WorkspaceStore store;
  private final Clock clock;
  private final java.util.function.Predicate<Map<String, Object>> dispatchable;

  public NodeDeliveries(WorkspaceStore store, Clock clock) {
    this(store, clock, row -> true);
  }

  public NodeDeliveries(
      WorkspaceStore store,
      Clock clock,
      java.util.function.Predicate<Map<String, Object>> dispatchable) {
    this.store = store;
    this.clock = clock;
    this.dispatchable = dispatchable;
  }

  public List<Delivery> claim(UUID node, UUID session, Set<UUID> inFlight) {
    return claim(node, session, inFlight, false);
  }

  public List<Delivery> claim(UUID node, UUID session, Set<UUID> inFlight, boolean fencedPurge) {
    List<Delivery> deliveries = new ArrayList<>();
    // A disconnect after the final send must still reach a terminal state without an ACK.
    var exhausted =
        store.jdbc.queryForList(
            "UPDATE workspace_job SET done=true,failed=true,last_error=COALESCE(last_error,'common.unavailable') WHERE tenant_id=? AND NOT done AND kind IN ('restart','delete','legacy-purge') AND attempts>=? AND due_at<=? AND instance_id IN (SELECT id FROM instance WHERE tenant_id=? AND node_id=?) RETURNING id,instance_id,kind",
            store.tenant(),
            NodeDeliveryPolicy.MAX_ATTEMPTS,
            time(clock.instant()),
            store.tenant(),
            node);
    for (var job : exhausted)
      if (!job.get("kind").equals("restart"))
        deletionFailed(node, (UUID) job.get("id"), (UUID) job.get("instance_id"));
    var jobs =
        store.jdbc.queryForList(
            "SELECT j.* FROM workspace_job j JOIN instance i ON i.id=j.instance_id AND i.tenant_id=j.tenant_id WHERE j.tenant_id=? AND i.node_id=? AND (j.kind='delete' OR (j.kind='restart' AND NOT i.deleted) OR (j.kind='legacy-purge' AND ? AND EXISTS (SELECT 1 FROM shared_dsh_legacy_purge q JOIN shared_dsh_operation o ON o.tenant_id=q.tenant_id AND o.id=q.operation_id JOIN shared_dsh_placement p ON p.tenant_id=o.tenant_id AND p.id=o.placement_id AND p.pool_id=o.target_pool JOIN shared_dsh_pool t ON t.tenant_id=p.tenant_id AND t.id=p.pool_id WHERE p.state='ready' AND t.state='ready' AND q.phase='queued' AND q.confirmed_epoch=p.epoch AND q.confirmed_revision=p.revision AND q.confirmed_auth_generation=p.auth_generation AND o.legacy_cleanup_reserved AND q.tenant_id=j.tenant_id AND q.legacy_instance_id=i.id AND q.node_id=i.node_id AND q.stopped_generation+1=j.generation AND i.generation=j.generation AND i.deleted AND i.purge_data AND q.confirmed_by IS NOT NULL))) AND NOT j.done AND j.due_at<=? AND j.attempts<? ORDER BY j.due_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT 32",
            store.tenant(),
            node,
            fencedPurge,
            time(clock.instant()),
            NodeDeliveryPolicy.MAX_ATTEMPTS);
    for (var job : jobs) {
      UUID id = (UUID) job.get("id");
      if (inFlight.contains(id)) continue;
      if (job.get("kind").equals("restart")
          && !dispatchable.test(store.instance((UUID) job.get("instance_id")))) continue;
      int attempt = ((Number) job.get("attempts")).intValue() + 1;
      try {
        String kind = (String) job.get("kind");
        var message = SessionResponse.newBuilder();
        if (kind.equals("restart"))
          message.setCommand(Command.parseFrom((byte[]) job.get("command")));
        else message.setDelete(DeleteInstance.parseFrom((byte[]) job.get("command")));
        Instant deadline = clock.instant().plus(NodeDeliveryPolicy.ACK_TIMEOUT);
        store.jdbc.update(
            "UPDATE workspace_job SET attempts=?,dispatched_session=?,sent_at=?,due_at=? WHERE tenant_id=? AND id=?",
            attempt,
            session,
            time(clock.instant()),
            time(deadline.plus(NodeDeliveryPolicy.backoff(attempt))),
            store.tenant(),
            id);
        deliveries.add(
            new Delivery(
                id,
                (UUID) job.get("instance_id"),
                kind.equals("legacy-purge") ? "delete" : kind,
                ((Number) job.get("generation")).longValue(),
                attempt,
                deadline,
                message.build()));
      } catch (com.google.protobuf.InvalidProtocolBufferException e) {
        throw new IllegalStateException("Invalid persisted node job", e);
      }
    }
    return deliveries;
  }

  public void result(UUID node, UUID session, Delivery delivery, CommandResult result) {
    finish(
        node,
        session,
        delivery,
        result.getOk(),
        result.toByteArray(),
        result.getOk() ? null : result.getError().getCode());
  }

  public void timeout(UUID node, UUID session, Delivery delivery) {
    finish(node, session, delivery, false, null, "common.unavailable");
  }

  private void finish(
      UUID node, UUID session, Delivery delivery, boolean ok, byte[] result, String error) {
    boolean failed = !ok && NodeDeliveryPolicy.exhausted(delivery.attempt());
    int updated =
        store.jdbc.update(
            "UPDATE workspace_job SET done=?,failed=?,result=?,last_error=?,due_at=? WHERE tenant_id=? AND id=? AND instance_id=? AND dispatched_session=? AND attempts=? AND NOT done AND instance_id IN (SELECT id FROM instance WHERE tenant_id=? AND node_id=?)",
            ok || failed,
            failed,
            result,
            error,
            time(clock.instant().plus(NodeDeliveryPolicy.backoff(delivery.attempt()))),
            store.tenant(),
            delivery.id(),
            delivery.instance(),
            session,
            delivery.attempt(),
            store.tenant(),
            node);
    if (updated == 1 && failed && delivery.kind().equals("delete"))
      deletionFailed(node, delivery.id(), delivery.instance());
  }

  private void deletionFailed(UUID node, UUID job, UUID instance) {
    UUID tenant = store.tenant();
    store.jdbc.update(
        """
        UPDATE shared_dsh_legacy_purge q SET phase='failed' FROM workspace_job j
        WHERE q.tenant_id=? AND j.tenant_id=q.tenant_id AND j.id=? AND j.kind='legacy-purge'
          AND j.instance_id=q.legacy_instance_id AND j.generation=q.stopped_generation+1 AND q.phase='queued'
        """,
        tenant,
        job);
    org.springframework.transaction.support.TransactionSynchronizationManager
        .registerSynchronization(
            new org.springframework.transaction.support.TransactionSynchronization() {
              @Override
              public void afterCommit() {
                org.slf4j.LoggerFactory.getLogger(NodeDeliveries.class)
                    .error(
                        "Node deletion exhausted retries: tenant={} node={} instance={} job={}; capacity remains reserved until ABSENT is confirmed",
                        tenant,
                        node,
                        instance,
                        job);
              }
            });
  }

  public void deleted(UUID node, UUID session, Delivery delivery, InstanceStatus status) {
    if (delivery.kind().equals("delete")
        && delivery.generation() == status.getObservedGeneration()
        && status.getPhase() == InstancePhase.INSTANCE_PHASE_ABSENT)
      finish(node, session, delivery, true, status.toByteArray(), null);
  }
}
