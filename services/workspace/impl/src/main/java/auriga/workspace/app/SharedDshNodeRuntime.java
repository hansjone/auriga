package auriga.workspace.app;

import static auriga.workspace.domain.SharedDshPolicy.intent;

import auriga.contracts.node.v1.*;
import auriga.iam.api.PlatformSystemAgents;
import auriga.workspace.persistence.WorkspaceStore;
import java.util.*;

/** Initial preparation over the existing mTLS, tenant-transaction and node-session fence. */
public final class SharedDshNodeRuntime {
  public static final String CAPABILITY = "auriga.shared-dsh-runtime";
  public static final String PREPARATION = "prepare-v1";
  public static final String PROCESS_CAPABILITY = "auriga.shared-dsh-process";
  public static final String PROCESS = "persistent-v1";

  public record Delivery(UUID id, SharedDshRuntimeIntent intent) {}

  public record Batch(List<Delivery> deliveries, UUID next) {}

  public record Views(List<SharedDshResourceView> views, UUID next) {}

  private final WorkspaceStore store;
  private final SharedDshPlacements placements;

  public SharedDshNodeRuntime(WorkspaceStore store, SharedDshPlacements placements) {
    this.store = store;
    this.placements = placements;
  }

  public static boolean supportsEmptyRecovery(Hello hello) {
    return supports(hello)
        && "fenced-v1"
            .equals(hello.getLabelsOrDefault(SharedDshPlacements.EMPTY_RECOVERY_CAPABILITY, ""));
  }

  public Optional<EmptySharedPoolRecoveryIntent> pendingEmptyPoolRecovery(UUID node) {
    return placements.pendingEmptyPoolRecovery(node);
  }

  public boolean acceptEmptyPoolRecovery(
      UUID node, EmptySharedPoolRecoveryIntent sent, EmptySharedPoolRecoveryReceipt reply) {
    return placements.acceptEmptyPoolRecovery(node, sent, reply);
  }

  public static boolean supports(Hello hello) {
    return hello.getOs().equals("linux")
        && hello.getDriversList().contains(RuntimeKind.RUNTIME_KIND_DOCKER)
        && PREPARATION.equals(hello.getLabelsOrDefault(CAPABILITY, ""))
        && PROCESS.equals(hello.getLabelsOrDefault(PROCESS_CAPABILITY, ""));
  }

  /** Called only inside NodeSessionLease.guard, after Hello and Inventory. */
  public Batch pending(UUID node, UUID after) {
    var authority = store.node(node);
    if ((boolean) authority.get("revoked")
        || !(boolean) authority.get("schedulable")
        || (boolean) authority.get("draining")) return new Batch(List.of(), null);
    var result = new ArrayList<Delivery>();
    var page = placements.pendingRuntime(after);
    for (var delivery : page) {
      SharedDshRuntimeIntent command;
      try {
        command = SharedDshRuntimeIntent.parseFrom(delivery.payload());
      } catch (com.google.protobuf.InvalidProtocolBufferException e) {
        throw new IllegalStateException("Invalid shared runtime outbox payload", e);
      }
      if (!current(command)) continue;
      UUID pool = UUID.fromString(command.getBinding().getPhysicalInstanceId());
      var owner = owners(pool);
      if (owner.isEmpty()) {
        if (command.getAction().equals("stop-pool")) {
          if (!legacyStopOwner(node, command)) continue;
        } else {
          if (!command.getAction().equals("prepare-empty")) continue;
          // The tenant lock held by the node-session guard serializes competing first claims.
          store.jdbc.update(
              "INSERT INTO shared_dsh_pool_node(tenant_id,pool_id,node_id) VALUES(?,?,?)",
              store.tenant(),
              pool,
              node);
        }
      } else if (!node.equals(owner.getFirst().get("node_id"))) continue;
      result.add(new Delivery(delivery.id(), command));
    }
    return new Batch(List.copyOf(result), page.size() < 100 ? null : page.getLast().id());
  }

  /** Receipt may advance only the exact immutable command sent on this fenced session. */
  public boolean receipt(UUID node, Delivery sent, SharedDshRuntimeReceipt receipt) {
    return receipt(node, sent, receipt, placements::confirmInitial);
  }

  /** Observe the entry before acquiring the tenant write lock used to confirm it. */
  public Optional<SharedDshBinding> observeInitial(Delivery sent, SharedDshRuntimeReceipt receipt) {
    var command = sent.intent();
    if (!command.getAction().equals("prepare-empty") || !matches(command, receipt))
      return Optional.empty();
    return placements.observeInitial(command, receipt)
        ? Optional.of(command.getBinding())
        : Optional.empty();
  }

  public boolean receipt(
      UUID node,
      Delivery sent,
      SharedDshRuntimeReceipt receipt,
      Optional<SharedDshBinding> observed) {
    return receipt(
        node,
        sent,
        receipt,
        reply -> observed.isPresent() && placements.confirmInitial(reply, observed.get()));
  }

  private static boolean matches(SharedDshRuntimeIntent command, SharedDshRuntimeReceipt receipt) {
    return receipt.getOperationId().equals(command.getOperationId())
        && receipt.getBinding().equals(command.getBinding())
        && receipt.getAction().equals(command.getAction());
  }

  private boolean receipt(
      UUID node,
      Delivery sent,
      SharedDshRuntimeReceipt receipt,
      java.util.function.Predicate<SharedDshRuntimeReceipt> confirmInitial) {
    var command = sent.intent();
    if (!matches(command, receipt) || !current(command)) return false;
    var owner = owners(UUID.fromString(command.getBinding().getPhysicalInstanceId()));
    if (owner.isEmpty()
        ? !legacyStopOwner(node, command)
        : !node.equals(owner.getFirst().get("node_id"))) return false;
    boolean accepted =
        owner.isEmpty()
            ? placements.legacyStopReceipt(receipt)
            : command.getAction().equals("stop-pool")
                ? placements.receipt(receipt)
                : confirmInitial.test(receipt);
    if (!accepted) return false;
    // Same tenant transaction as confirmInitial. Sending a frame never acknowledges the outbox.
    placements.delivered(sent.id());
    return true;
  }

  /** The synthetic maintenance source uses the original instance's pinned node, not a claim. */
  private boolean legacyStopOwner(UUID node, SharedDshRuntimeIntent command) {
    var b = command.getBinding();
    if (!command.getAction().equals("stop-pool")
        || b.getMode() != DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED) return false;
    var rows =
        store.jdbc.queryForList(
            "SELECT i.* FROM instance i JOIN shared_dsh_maintenance m"
                + " ON m.tenant_id=i.tenant_id AND m.legacy_instance_id=i.id AND m.member_id=i.owner_id"
                + " JOIN shared_dsh_operation o ON o.tenant_id=m.tenant_id AND o.id=m.operation_id"
                + " JOIN shared_dsh_placement p ON p.tenant_id=o.tenant_id AND p.id=o.placement_id"
                + " WHERE i.tenant_id=? AND i.id=? AND i.node_id=? AND i.owner_id=?"
                + " AND i.shared_rebuild_hold AND NOT i.deleted AND NOT i.purge_data"
                + " AND i.phase='stopped' AND i.observed_generation=i.generation"
                + " AND NOT i.ready AND NOT i.restart_pending"
                + " AND m.state='accepted' AND o.id=? AND o.purpose='maintenance'"
                + " AND o.action='stop-pool' AND o.state IN ('blocked','draining') AND o.intent=?"
                + " AND p.id=? AND p.member_id=i.owner_id AND p.pool_id=i.id"
                + " AND p.mode='dedicated' AND p.state='switching' AND p.epoch=?",
            store.tenant(),
            UUID.fromString(b.getPhysicalInstanceId()),
            node,
            UUID.fromString(b.getMemberId()),
            UUID.fromString(command.getOperationId()),
            command.toByteArray(),
            UUID.fromString(b.getPlacementId()),
            b.getEpoch() + 1);
    return rows.size() == 1
        && WorkspaceService.spec(rows.getFirst()).getDesired()
            == DesiredState.DESIRED_STATE_STOPPED;
  }

  /** Internal authorization precondition only; no archive action is dispatched here. */
  public boolean mayArchiveParkedLegacy(UUID node, UUID operation, long generation) {
    return parkedLegacyArchiveIntent(node, operation, generation).isPresent();
  }

  /** Constructs the immutable command only from durable source and stop evidence. */
  public Optional<LegacyWorkspaceArchiveIntent> parkedLegacyArchiveIntent(
      UUID node, UUID operation, long generation) {
    if (generation < 1) return Optional.empty();
    return store.tx(
        () -> {
          store.lock();
          var rows =
              store.jdbc.queryForList(
                  """
                  SELECT i.spec,o.source_binding,s.intent,s.receipt,s.created_at,
                         p.id AS placement_id,p.member_id,p.pool_id,p.epoch,p.revision
                  FROM shared_dsh_operation o
                  JOIN shared_dsh_maintenance m ON m.tenant_id=o.tenant_id AND m.operation_id=o.id
                  JOIN shared_dsh_placement p ON p.tenant_id=o.tenant_id AND p.id=o.placement_id
                  JOIN instance i ON i.tenant_id=m.tenant_id AND i.id=m.legacy_instance_id AND i.owner_id=m.member_id
                  JOIN node n ON n.tenant_id=i.tenant_id AND n.id=i.node_id
                  JOIN shared_dsh_pool_stop s ON s.tenant_id=o.tenant_id AND s.id=o.id AND s.pool_id=i.id
                  WHERE o.tenant_id=? AND o.id=? AND i.node_id=? AND NOT n.revoked
                    AND i.generation=? AND i.observed_generation=i.generation AND i.phase='stopped'
                    AND i.shared_rebuild_hold AND NOT i.deleted AND NOT i.purge_data
                    AND NOT i.ready AND NOT i.restart_pending
                    AND o.purpose='maintenance' AND o.state='blocked' AND o.action='discard-sessions'
                    AND o.failure_code='recovery-required' AND o.source_stopped
                    AND NOT o.sessions_discarded AND o.archive_id IS NULL AND NOT o.recovery_pending
                    AND m.state='accepted' AND p.state='switching' AND p.mode='dedicated'
                    AND p.member_id=i.owner_id AND p.pool_id=i.id
                    AND s.state='retired' AND s.receipt IS NOT NULL
                  """,
                  store.tenant(),
                  operation,
                  node,
                  generation);
          if (rows.size() != 1) return Optional.empty();
          var row = rows.getFirst();
          try {
            var spec = WorkspaceService.spec(row);
            var binding = SharedDshBinding.parseFrom((byte[]) row.get("source_binding"));
            var stop = SharedDshRuntimeIntent.parseFrom((byte[]) row.get("intent"));
            var proof = SharedDshRuntimeReceipt.parseFrom((byte[]) row.get("receipt"));
            boolean valid =
                spec.getDesired() == DesiredState.DESIRED_STATE_STOPPED
                    && spec.getGeneration() == generation
                    && spec.getTenantId().equals(store.tenant().toString())
                    && spec.getInstanceId().equals(row.get("pool_id").toString())
                    && spec.getOwnerId().equals(row.get("member_id").toString())
                    && binding.getTenantId().equals(spec.getTenantId())
                    && binding.getPhysicalInstanceId().equals(spec.getInstanceId())
                    && binding.getMemberId().equals(spec.getOwnerId())
                    && binding.getPlacementId().equals(row.get("placement_id").toString())
                    && binding.getMode() == DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED
                    && binding.getEpoch() + 1 == ((Number) row.get("epoch")).longValue()
                    && binding.getRevision() + 1 == ((Number) row.get("revision")).longValue()
                    && stop.equals(intent(operation.toString(), binding, "stop-pool"))
                    && proof.getObservedAt() >= ((Number) row.get("created_at")).longValue()
                    && auriga.workspace.domain.SharedDshPolicy.confirms(
                        stop, proof, placements.now());
            if (!valid) return Optional.empty();
            return Optional.of(
                LegacyWorkspaceArchiveIntent.newBuilder()
                    .setSchemaVersion(1)
                    .setOperationId(operation.toString())
                    .setNodeId(node.toString())
                    .setSource(binding)
                    .setStoppedGeneration(generation)
                    .build());
          } catch (com.google.protobuf.InvalidProtocolBufferException corrupt) {
            return Optional.empty();
          }
        });
  }

  public static final String LEGACY_ARCHIVE_CAPABILITY = "auriga.legacy-workspace-archive";
  public static final long LEGACY_ARCHIVE_ATTEMPT_SECONDS = 150;
  private static final long LEGACY_ARCHIVE_REQUEST_SECONDS = 900;

  /** An explicit, separately authorized caller must queue the copy; no automatic enqueue. */
  public boolean queueLegacyArchive(UUID node, UUID operation, long generation) {
    return store.tx(
        () -> {
          store.lock();
          var command = parkedLegacyArchiveIntent(node, operation, generation);
          if (command.isEmpty()) return false;
          long now = placements.now();
          store.jdbc.update(
              "INSERT INTO shared_dsh_legacy_archive_request(tenant_id,operation_id,node_id,intent,expires_at,next_attempt_at)"
                  + " VALUES(?,?,?,?,?,?) ON CONFLICT (tenant_id,operation_id) DO UPDATE"
                  + " SET expires_at=excluded.expires_at,next_attempt_at=excluded.next_attempt_at,attempts=0"
                  + " WHERE shared_dsh_legacy_archive_request.node_id=excluded.node_id"
                  + " AND shared_dsh_legacy_archive_request.intent=excluded.intent"
                  + " AND (shared_dsh_legacy_archive_request.expires_at<excluded.next_attempt_at OR"
                  + " (shared_dsh_legacy_archive_request.attempts=3 AND shared_dsh_legacy_archive_request.next_attempt_at<excluded.next_attempt_at))"
                  + " AND NOT EXISTS (SELECT 1 FROM shared_dsh_legacy_archive a WHERE a.tenant_id=excluded.tenant_id AND a.operation_id=excluded.operation_id)",
              store.tenant(),
              operation,
              node,
              command.get().toByteArray(),
              now + LEGACY_ARCHIVE_REQUEST_SECONDS,
              now);
          return archiveWasRequested(node, operation, command.get());
        });
  }

  /** Called on the authenticated original node's leased stream. */
  public Optional<LegacyWorkspaceArchiveIntent> pendingLegacyArchive(UUID node) {
    return store.tx(
        () -> {
          store.lock();
          var rows =
              store.jdbc.queryForList(
                  "SELECT q.operation_id,q.intent FROM shared_dsh_legacy_archive_request q"
                      + " WHERE q.tenant_id=? AND q.node_id=? AND NOT EXISTS (SELECT 1 FROM shared_dsh_legacy_archive a"
                      + " WHERE a.tenant_id=q.tenant_id AND a.operation_id=q.operation_id)"
                      + " AND q.operation_id IN (SELECT id FROM shared_dsh_operation WHERE tenant_id=q.tenant_id AND state='blocked')"
                      + " AND q.attempts<3 AND q.next_attempt_at<=? AND q.expires_at>=?"
                      + " ORDER BY q.next_attempt_at,q.operation_id LIMIT 100",
                  store.tenant(),
                  node,
                  placements.now(),
                  placements.now() + LEGACY_ARCHIVE_ATTEMPT_SECONDS);
          for (var row : rows) {
            try {
              var claimed = LegacyWorkspaceArchiveIntent.parseFrom((byte[]) row.get("intent"));
              var current =
                  parkedLegacyArchiveIntent(
                          node, (UUID) row.get("operation_id"), claimed.getStoppedGeneration())
                      .filter(claimed::equals);
              if (current.isPresent()) {
                store.jdbc.update(
                    "UPDATE shared_dsh_legacy_archive_request"
                        + " SET attempts=attempts+1,next_attempt_at=? WHERE tenant_id=? AND operation_id=?",
                    placements.now() + LEGACY_ARCHIVE_ATTEMPT_SECONDS,
                    store.tenant(),
                    row.get("operation_id"));
                return current;
              }
            } catch (com.google.protobuf.InvalidProtocolBufferException corrupt) {
              // No action may be sent from a corrupt persisted intent.
            }
          }
          return Optional.empty();
        });
  }

  private boolean archiveWasRequested(
      UUID node, UUID operation, LegacyWorkspaceArchiveIntent sent) {
    return !store
        .jdbc
        .queryForList(
            "SELECT operation_id FROM shared_dsh_legacy_archive_request"
                + " WHERE tenant_id=? AND operation_id=? AND node_id=? AND intent=?",
            store.tenant(),
            operation,
            node,
            sent.toByteArray())
        .isEmpty();
  }

  /** Persists copy evidence; it is not a reset receipt and cannot advance placement. */
  public boolean recordLegacyArchive(
      UUID node, LegacyWorkspaceArchiveIntent sent, LegacyWorkspaceArchiveReceipt receipt) {
    if (!receipt.getUnknownFields().asMap().isEmpty()
        || !receipt.getIntent().equals(sent)
        || !sent.getNodeId().equals(node.toString())
        || !receipt.getArchiveDigest().matches("sha256:[0-9a-f]{64}")
        || !auriga.workspace.domain.SharedDshPolicy.uuid(sent.getOperationId())) return false;
    UUID operation = UUID.fromString(sent.getOperationId());
    return store.tx(
        () -> {
          store.lock();
          if (!archiveWasRequested(node, operation, sent)
              || parkedLegacyArchiveIntent(node, operation, sent.getStoppedGeneration())
                  .filter(sent::equals)
                  .isEmpty()) return false;
          var existing =
              store.jdbc.queryForList(
                  "SELECT intent,digest FROM shared_dsh_legacy_archive WHERE tenant_id=? AND operation_id=?",
                  store.tenant(),
                  operation);
          if (!existing.isEmpty()) {
            var row = existing.getFirst();
            return Arrays.equals((byte[]) row.get("intent"), sent.toByteArray())
                && receipt.getArchiveDigest().equals(row.get("digest"));
          }
          if (store
              .jdbc
              .queryForList(
                  "SELECT operation_id FROM shared_dsh_legacy_archive_request"
                      + " WHERE tenant_id=? AND operation_id=? AND attempts>0 AND expires_at>=? AND next_attempt_at>=?",
                  store.tenant(),
                  operation,
                  placements.now(),
                  placements.now())
              .isEmpty()) return false;
          return store.jdbc.update(
                  "INSERT INTO shared_dsh_legacy_archive(tenant_id,operation_id,intent,digest,recorded_at) VALUES(?,?,?,?,?)",
                  store.tenant(),
                  operation,
                  sent.toByteArray(),
                  receipt.getArchiveDigest(),
                  placements.now())
              == 1;
        });
  }

  private List<Map<String, Object>> owners(UUID pool) {
    return store.jdbc.queryForList(
        "SELECT node_id FROM shared_dsh_pool_node WHERE tenant_id=? AND pool_id=?",
        store.tenant(),
        pool);
  }

  private boolean current(SharedDshRuntimeIntent command) {
    var binding = command.getBinding();
    if (command.getAction().equals("stop-pool")
        && binding.getTenantId().equals(store.tenant().toString())) {
      if (!auriga.workspace.domain.SharedDshPolicy.uuid(command.getOperationId())) return false;
      var stops =
          store.jdbc.queryForList(
              "SELECT intent FROM shared_dsh_pool_stop WHERE tenant_id=? AND id=? AND state='waiting'",
              store.tenant(),
              UUID.fromString(command.getOperationId()));
      return stops.size() == 1
          && Arrays.equals(command.toByteArray(), (byte[]) stops.getFirst().get("intent"));
    }
    if (!command.getOperationId().equals(binding.getPlacementId())
        || !binding.getTenantId().equals(store.tenant().toString())
        || (binding.getMode() != DshInstanceMode.DSH_INSTANCE_MODE_SHARED
            && binding.getMode() != DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED)
        || !auriga.workspace.domain.SharedDshPolicy.uuid(command.getOperationId())) return false;
    var rows =
        store.jdbc.queryForList(
            "SELECT x.* FROM shared_dsh_placement x JOIN shared_dsh_pool p ON"
                + " p.tenant_id=x.tenant_id AND p.id=x.pool_id WHERE x.tenant_id=? AND x.id=?"
                + " AND x.state='pending' AND p.state IN ('pending','ready')",
            store.tenant(),
            UUID.fromString(command.getOperationId()));
    return !rows.isEmpty()
        && command.equals(
            intent(
                command.getOperationId(),
                SharedDshPlacements.binding(rows.getFirst()),
                "prepare-empty"));
  }

  /** Fresh page on every connection and subsequent dispatch, including ready pools. */
  public Views views(UUID node, UUID after) {
    var rows =
        store.jdbc.queryForList(
            "SELECT x.* FROM shared_dsh_placement x JOIN shared_dsh_pool_node n ON"
                + " n.tenant_id=x.tenant_id AND n.pool_id=x.pool_id JOIN shared_dsh_pool p ON"
                + " p.tenant_id=x.tenant_id AND p.id=x.pool_id WHERE x.tenant_id=? AND n.node_id=?"
                + " AND x.state IN ('pending','ready') AND p.state IN ('pending','ready')"
                + " AND (?::uuid IS NULL OR x.id>?) ORDER BY x.id LIMIT 100",
            store.tenant(),
            node,
            after,
            after);
    var views = new ArrayList<SharedDshResourceView>();
    for (var row : rows) views.add(placements.resourceView(SharedDshPlacements.binding(row)));
    return new Views(
        List.copyOf(views), rows.size() < 100 ? null : (UUID) rows.getLast().get("id"));
  }

  /** Authoritative view for one owned placement so prepare-empty never outruns its snapshot. */
  public Optional<SharedDshResourceView> view(UUID node, SharedDshBinding binding) {
    if (!binding.getTenantId().equals(store.tenant().toString())) return Optional.empty();
    var owner = owners(UUID.fromString(binding.getPhysicalInstanceId()));
    if (owner.size() != 1 || !node.equals(owner.getFirst().get("node_id"))) return Optional.empty();
    try {
      return Optional.of(placements.resourceView(binding));
    } catch (auriga.common.error.AurigaException e) {
      if (e.errorCode() == auriga.common.error.CommonErrors.NOT_FOUND) return Optional.empty();
      throw e;
    }
  }

  private void requireOwner(UUID node, SharedDshBinding binding) {
    var rows = owners(UUID.fromString(binding.getPhysicalInstanceId()));
    if (!binding.getTenantId().equals(store.tenant().toString())
        || rows.size() != 1
        || !node.equals(rows.getFirst().get("node_id")))
      throw new auriga.common.error.AurigaException(auriga.common.error.CommonErrors.FORBIDDEN);
  }

  public void resourceReport(UUID node, SharedDshResourceReport report) {
    requireOwner(node, report.getBinding());
    placements.reportResource(report);
  }

  public void guardian(UUID node, SharedDshGuardianImpact impact) {
    if (impact.getAffectedCount() == 0) throw new IllegalArgumentException("Empty guardian impact");
    for (var binding : impact.getAffectedList()) requireOwner(node, binding);
    placements.nodeGuardian(impact);
  }

  public void memory(UUID node, UUID holder, long connectedAt, SharedDshPoolMemorySample sample) {
    placements.memory(node, holder, connectedAt, sample);
  }

  public void admit(UUID node, UUID holder, SharedDshSessionBinding binding, String task) {
    placements.admit(node, holder, binding, task);
  }

  /** The caller holds the NodeControl lease and Workspace tenant lock. */
  public PlatformSystemAgents.NetworkAddress reserveSystemNetworkAddress(
      UUID node, SharedDshBinding binding) {
    requireSystemOwner(node, binding);
    return placements.reserveSystemNetworkAddress(binding);
  }

  private void requireSystemOwner(UUID node, SharedDshBinding binding) {
    auriga.workspace.domain.SharedDshPolicy.valid(
        binding.getUnknownFields().asMap().isEmpty()
            && binding.getMode() == DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED
            && auriga.workspace.domain.SharedDshPolicy.uuid(binding.getPhysicalInstanceId())
            && auriga.workspace.domain.SharedDshPolicy.uuid(binding.getMemberId()));
    var owner = store.node(node);
    if (Boolean.TRUE.equals(owner.get("revoked")))
      throw new auriga.common.error.AurigaException(auriga.common.error.CommonErrors.FORBIDDEN);
    requireOwner(node, binding);
  }

  public java.util.function.Supplier<PlatformSystemAgents.NetworkLease> acquireSystemNetworkLease(
      UUID node, SharedDshBinding binding, java.util.Map<String, String> profile, String confirm) {
    requireSystemOwner(node, binding);
    return placements.acquireSystemNetworkLease(node, binding, profile, confirm);
  }

  /** Read-only authority check before a cold connection waits; Admit rechecks it atomically. */
  public void validateAdmission(UUID node, SharedDshSessionBinding binding, String task) {
    auriga.workspace.domain.SharedDshPolicy.valid(
        binding.getUnknownFields().asMap().isEmpty()
            && auriga.workspace.domain.SharedDshPolicy.uuid(task)
            && auriga.workspace.domain.SharedDshPolicy.uuid(binding.getPhysicalInstanceId())
            && auriga.workspace.domain.SharedDshPolicy.uuid(binding.getSessionId()));
    var registered =
        new SharedDshEntryQueries(store, placements)
            .lookup(
                UUID.fromString(binding.getPhysicalInstanceId()),
                UUID.fromString(binding.getSessionId()));
    if (!registered.equals(binding))
      throw new auriga.common.error.AurigaException(auriga.common.error.CommonErrors.NOT_FOUND);
    requireOwner(
        node,
        SharedDshBinding.newBuilder()
            .setTenantId(binding.getTenantId())
            .setPhysicalInstanceId(binding.getPhysicalInstanceId())
            .build());
  }

  public void release(UUID node, SharedDshSessionBinding binding, String task) {
    placements.release(node, binding, task);
  }
}
