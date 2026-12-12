package auriga.workspace.app;

import static auriga.workspace.domain.SharedDshErrors.*;
import static auriga.workspace.domain.SharedDshPolicy.*;

import auriga.common.error.*;
import auriga.common.persistence.UuidV7;
import auriga.contracts.node.v1.*;
import auriga.iam.api.PlatformSystemAgents;
import auriga.workspace.api.SharedDshAuthority;
import auriga.workspace.domain.SharedDshEvents;
import auriga.workspace.persistence.WorkspaceStore;
import java.time.Clock;
import java.util.*;

/**
 * Durable authority. Not auto-enabled: trusted IAM, resource, node and entry adapters are
 * mandatory.
 */
public final class SharedDshPlacements implements SharedDshAuthority {
  /** Probe must use the normal edge page, validate the expected binding, and fail closed. */
  public interface EntryProbe {
    boolean ready(SharedDshBinding binding);

    default boolean servedMemberPage(UUID ticket) {
      return false;
    }
  }

  public record Delivery(UUID id, String kind, byte[] payload) {}

  private final WorkspaceStore store;
  private final Inputs inputs;
  private final EntryProbe entry;
  private final Clock clock;
  private final SharedDshTaskAdmission tasks;
  private final PlatformSystemAgents systemAgents;

  public SharedDshPlacements(WorkspaceStore store, Inputs inputs, EntryProbe entry, Clock clock) {
    this(store, inputs, entry, clock, null);
  }

  public SharedDshPlacements(
      WorkspaceStore store,
      Inputs inputs,
      EntryProbe entry,
      Clock clock,
      PlatformSystemAgents systemAgents) {
    this.store = store;
    this.inputs = inputs;
    this.entry = entry;
    this.clock = clock;
    this.tasks = new SharedDshTaskAdmission(store, this, clock);
    this.systemAgents = systemAgents;
  }

  long now() {
    return clock.instant().getEpochSecond();
  }

  private <T> T locked(java.util.function.Supplier<T> work) {
    // Join our caller's tenant transaction directly. Handled authority errors must not mark
    // the outer stop-receipt transaction rollback-only through a nested TransactionTemplate.
    if (org.springframework.transaction.support.TransactionSynchronizationManager
        .isActualTransactionActive()) {
      auriga.common.persistence.TenantTransactionManager.verifyTransactionTenant();
      store.lock();
      return work.get();
    }
    return store.tx(
        () -> {
          store.lock();
          return work.get();
        });
  }

  private UUID tenant() {
    return store.tenant();
  }

  private Map<String, Object> member(UUID member) {
    return store.one(
        "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND member_id=? FOR UPDATE",
        tenant(),
        member);
  }

  private Map<String, Object> operation(UUID id) {
    return store.one(
        "SELECT * FROM shared_dsh_operation WHERE tenant_id=? AND id=? FOR UPDATE", tenant(), id);
  }

  private static long number(Map<String, Object> row, String key) {
    return ((Number) row.get(key)).longValue();
  }

  public static SharedDshBinding binding(Map<String, Object> row) {
    return SharedDshBinding.newBuilder()
        .setTenantId(row.get("tenant_id").toString())
        .setMemberId(row.get("member_id").toString())
        .setPlacementId(row.get("id").toString())
        .setPhysicalInstanceId(row.get("pool_id").toString())
        .setMode(mode(row.get("mode").toString()))
        .setEpoch(number(row, "epoch"))
        .setRevision(number(row, "revision"))
        .build();
  }

  private void queue(String kind, byte[] bytes) {
    store.jdbc.update(
        "INSERT INTO shared_dsh_outbox(id,tenant_id,kind,payload,created_at) SELECT ?,?,?,?,? WHERE"
            + " NOT EXISTS (SELECT 1 FROM shared_dsh_outbox WHERE tenant_id=? AND kind=? AND"
            + " payload=? AND NOT delivered)",
        UuidV7.next(),
        tenant(),
        kind,
        bytes,
        now(),
        tenant(),
        kind,
        bytes);
  }

  private void emit(String kind, com.google.protobuf.MessageLite payload) {
    if (kind.equals("runtime")) queue(kind, payload.toByteArray());
    else emitJson(kind, SharedDshEvents.data(payload));
  }

  private void emitJson(String kind, Map<String, Object> data) {
    queue(kind, WorkspaceService.JSON.writeValueAsBytes(data));
  }

  private Map<String, Object> placement(UUID id) {
    return store.one("SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND id=?", tenant(), id);
  }

  private void audit(Map<String, Object> op, String result, String failure) {
    var row = placement((UUID) op.get("placement_id"));
    var original = source(op);
    var event = new LinkedHashMap<String, Object>();
    event.put("operationId", op.get("id").toString());
    event.put("memberId", original.getMemberId());
    event.put("placementId", original.getPlacementId());
    event.put("fromMode", mode(original.getMode()));
    event.put("targetMode", op.get("target_mode"));
    event.put("epoch", number(row, "epoch"));
    event.put("revision", number(row, "revision"));
    event.put("sessionsDiscarded", Boolean.TRUE.equals(op.get("sessions_discarded")));
    event.put("actorId", op.get("actor_id").toString());
    if (failure != null) event.put("failureCode", failure);
    if (!result.equals("accepted") && op.get("purpose").equals("switch"))
      emitJson(
          result.equals("succeeded") ? "placement.switched" : "placement.switch_failed", event);
    var log = new LinkedHashMap<String, Object>(event);
    log.put("tenantId", tenant().toString());
    log.put("reason", op.get("reason"));
    log.put("stepUpRef", op.get("step_up_ref"));
    log.put("result", result);
    store.jdbc.update(
        "INSERT INTO shared_dsh_audit(id,tenant_id,operation_id,result,payload,created_at)"
            + " VALUES(?,?,?,?,?::jsonb,?)",
        UuidV7.next(),
        tenant(),
        op.get("id"),
        result,
        WorkspaceService.JSON.writeValueAsString(log),
        now());
  }

  private void requireAuthority(Map<String, Object> row, UUID session) {
    UUID member = (UUID) row.get("member_id");
    var agent = requireRuntimeSubject(row);
    if (agent == null) inputs.requireSession(tenant(), member, session);
    else live(agent.runtimeSession().equals(session));
    requireReadyPlacement(row, false);
  }

  private void requireReadyPlacement(Map<String, Object> row, boolean waitForPreparation) {
    var pool =
        store.one(
            "SELECT * FROM shared_dsh_pool WHERE tenant_id=? AND id=?",
            tenant(),
            row.get("pool_id"));
    live(
        pool.get("authorization_digest")
            .equals(inputs.authorizationSetDigest(tenant(), (UUID) row.get("member_id"))));
    if (waitForPreparation
        && ("pending".equals(row.get("state")) || "pending".equals(pool.get("state"))))
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    live(row.get("state").equals("ready") && pool.get("state").equals("ready"));
  }

  private PlatformSystemAgents.Agent requireRuntimeSubject(Map<String, Object> row) {
    UUID member = (UUID) row.get("member_id");
    var agent = systemAgents == null ? null : systemAgents.find(member);
    if (agent == null) inputs.requireMember(tenant(), member);
    else
      live(
          "dedicated".equals(row.get("mode"))
              && Objects.equals(agent.placement(), row.get("id"))
              && Objects.equals(agent.instance(), row.get("pool_id")));
    return agent;
  }

  private UUID reserve(UUID member, String mode) {
    String digest = inputs.authorizationSetDigest(tenant(), member);
    valid(digest != null && digest.matches("sha256:[a-f0-9]{64}"));
    if (mode.equals("shared")) {
      var pools =
          store.jdbc.queryForList(
              "SELECT p.* FROM shared_dsh_pool p WHERE p.tenant_id=? AND p.mode='shared'"
                  + " ORDER BY p.id LIMIT 2 FOR UPDATE",
              tenant());
      // The tenant lock also serializes the first pool reservation. Preserve existing pool
      // identity when authority changes, capacity fills or runtime recovery is pending.
      conflict(pools.size() <= 1);
      if (!pools.isEmpty()) {
        var pool = pools.getFirst();
        matched(pool.get("authorization_digest").equals(digest));
        if (!Set.of("pending", "ready").contains(pool.get("state")))
          throw new AurigaException(CommonErrors.UNAVAILABLE);
        conflict(number(pool, "memory_percent") < 80);
        long reserved =
            store.jdbc.queryForObject(
                "SELECT (SELECT count(*) FROM shared_dsh_placement x WHERE"
                    + " x.tenant_id=? AND x.pool_id=?)+(SELECT count(*) FROM"
                    + " shared_dsh_operation o JOIN shared_dsh_placement occupied ON occupied.tenant_id=o.tenant_id"
                    + " AND occupied.id=o.placement_id WHERE o.tenant_id=? AND o.target_pool=?"
                    + " AND occupied.pool_id<>o.target_pool AND o.state NOT IN ('succeeded','failed'))+(SELECT count(*) FROM"
                    + " shared_dsh_operation r WHERE r.tenant_id=? AND r.rollback_pool=?"
                    + " AND r.recovery_pending AND r.placement_id NOT IN (SELECT x.id FROM"
                    + " shared_dsh_placement x WHERE x.tenant_id=r.tenant_id AND x.pool_id=r.rollback_pool))",
                Long.class,
                tenant(),
                pool.get("id"),
                tenant(),
                pool.get("id"),
                tenant(),
                pool.get("id"));
        conflict(reserved < 20);
        return (UUID) pool.get("id");
      }
    }
    UUID pool = UuidV7.next();
    store.jdbc.update(
        "INSERT INTO shared_dsh_pool(id,tenant_id,mode,authorization_digest) VALUES(?,?,?,?)",
        pool,
        tenant(),
        mode,
        digest);
    return pool;
  }

  /** Must be called only after the portal adapter's Origin/CSRF checks. Does not issue tickets. */
  public Placement allocate(UUID member, UUID session) {
    store.register(tenant(), "tenant", tenant());
    return locked(
        () -> {
          inputs.requireMember(tenant(), member);
          inputs.requireSession(tenant(), member, session);
          var existing =
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND member_id=?",
                  tenant(),
                  member);
          if (existing.isEmpty()) {
            // Existing dedicated users require an explicit maintenance export/rebuild window.
            long legacyInstances =
                store.jdbc.queryForObject(
                    "SELECT count(*) FROM instance WHERE tenant_id=? AND owner_id=? AND NOT deleted",
                    Long.class,
                    tenant(),
                    member);
            if (legacyInstances > 0) throw new AurigaException(LEGACY_MIGRATION_REQUIRED);
            UUID id = UuidV7.next(), pool = reserve(member, "shared");
            store.jdbc.update(
                "INSERT INTO shared_dsh_placement(id,tenant_id,member_id,pool_id,mode)"
                    + " VALUES(?,?,?,?,'shared')",
                id,
                tenant(),
                member,
                pool);
            emit("runtime", intent(id.toString(), binding(member(member)), "prepare-empty"));
          }
          var row = member(member);
          if (row.get("state").equals("unavailable")) {
            var recovering =
                store.jdbc.queryForList(
                    "SELECT * FROM shared_dsh_operation WHERE tenant_id=? AND placement_id=? AND"
                        + " recovery_pending",
                    tenant(),
                    row.get("id"));
            if (!recovering.isEmpty()) retryRecovery((UUID) recovering.getFirst().get("id"));
            else if (store.jdbc.queryForObject(
                    "SELECT count(*) FROM shared_dsh_operation WHERE tenant_id=? AND placement_id=?"
                        + " AND state NOT IN ('succeeded','failed')",
                    Long.class,
                    tenant(),
                    row.get("id"))
                == 0) prepareMember(row);
          }
          row = member(member);
          return new Placement(
              binding(row), row.get("state").toString(), number(row, "auth_generation"));
        });
  }

  /**
   * Serialized on the deployment's control partition and recoverable across IAM/Workspace commits.
   */
  public Placement headquarters() {
    if (systemAgents == null) throw new AurigaException(CommonErrors.UNAVAILABLE);
    var agent = systemAgents.ensureHeadquarters();
    store.register(tenant(), "tenant", tenant());
    var allocated =
        locked(
            () -> {
              var existing =
                  store.jdbc.queryForList(
                      "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND member_id=?",
                      tenant(),
                      agent.subject());
              if (existing.isEmpty()) {
                UUID id = UuidV7.next(), pool = reserve(agent.subject(), "dedicated");
                store.jdbc.update(
                    """
                INSERT INTO shared_dsh_placement(id,tenant_id,member_id,pool_id,mode)
                VALUES(?,?,?,?,'dedicated')
                """,
                    id,
                    tenant(),
                    agent.subject(),
                    pool);
              }
              return binding(member(agent.subject()));
            });
    systemAgents.bindHeadquarters(
        agent.subject(),
        UUID.fromString(allocated.getPlacementId()),
        UUID.fromString(allocated.getPhysicalInstanceId()));
    return locked(
        () -> {
          var row = member(agent.subject());
          requireRuntimeSubject(row);
          if ("pending".equals(row.get("state")))
            emit("runtime", intent(allocated.getPlacementId(), binding(row), "prepare-empty"));
          if ("unavailable".equals(row.get("state"))) prepareMember(row);
          return new Placement(
              binding(row), row.get("state").toString(), number(row, "auth_generation"));
        });
  }

  public record HeadquartersOpen(Placement placement, UUID operatorHandle) {}

  PlatformSystemAgents.NetworkAddress reserveSystemNetworkAddress(SharedDshBinding requested) {
    return locked(
        () -> {
          requireSystemPlacement(requested);
          return systemAgents.reserveNetworkAddress(requested);
        });
  }

  private void requireSystemPlacement(SharedDshBinding requested) {
    var row = member(UUID.fromString(requested.getMemberId()));
    matched(binding(row).equals(requested));
    var agent = requireRuntimeSubject(row);
    if (agent == null) throw new AurigaException(CommonErrors.NOT_FOUND);
    requireReadyPlacement(row, true);
  }

  java.util.function.Supplier<PlatformSystemAgents.NetworkLease> acquireSystemNetworkLease(
      UUID host,
      SharedDshBinding requested,
      java.util.Map<String, String> profile,
      String confirm) {
    return locked(
        () -> {
          requireSystemPlacement(requested);
          return systemAgents.acquireNetworkLease(host, requested, profile, confirm);
        });
  }

  public HeadquartersOpen openHeadquarters() {
    var hq = headquarters();
    conflict("ready".equals(hq.state()));
    UUID subject = UUID.fromString(hq.binding().getMemberId());
    return new HeadquartersOpen(hq, systemAgents.openHeadquarters(subject));
  }

  @Override
  public Entry resolveEntry(UUID member, UUID placement, UUID browserSession) {
    var agent = systemAgents == null ? null : systemAgents.find(member);
    if (agent == null) return new Entry(resolve(member, placement, browserSession), browserSession);
    var runtime = systemAgents.resolveHeadquartersOperator(member, browserSession);
    return new Entry(resolve(member, placement, runtime), runtime);
  }

  @Override
  public Placement resolveNetwork(UUID member, UUID placement, UUID session, UUID host) {
    return locked(
        () -> {
          var row = member(member);
          if (!row.get("id").equals(placement)
              || !Boolean.TRUE.equals(
                  store.jdbc.queryForObject(
                      """
         SELECT EXISTS(SELECT 1 FROM shared_dsh_pool_node pn
           JOIN node n ON n.tenant_id=pn.tenant_id AND n.id=pn.node_id
           WHERE pn.tenant_id=? AND pn.pool_id=? AND n.id=? AND NOT n.revoked)
         """,
                      Boolean.class,
                      tenant(),
                      row.get("pool_id"),
                      host))) return null;
          requireAuthority(row, session);
          return new Placement(binding(row), "ready", number(row, "auth_generation"));
        });
  }

  @Override
  public Placement resolve(UUID member, UUID placement, UUID session) {
    return locked(
        () -> {
          var row = member(member);
          if (!row.get("id").equals(placement)) throw new AurigaException(CommonErrors.NOT_FOUND);
          requireAuthority(row, session);
          return new Placement(binding(row), "ready", number(row, "auth_generation"));
        });
  }

  public boolean confirmInitial(SharedDshRuntimeReceipt receipt) {
    return confirmInitial(receipt, entry::ready);
  }

  boolean observeInitial(SharedDshRuntimeIntent command, SharedDshRuntimeReceipt receipt) {
    return confirms(command, receipt, now()) && entry.ready(command.getBinding());
  }

  boolean confirmInitial(SharedDshRuntimeReceipt receipt, SharedDshBinding observed) {
    return confirmInitial(receipt, observed::equals);
  }

  private boolean confirmInitial(
      SharedDshRuntimeReceipt receipt, java.util.function.Predicate<SharedDshBinding> observed) {
    return locked(
        () -> {
          var row =
              store.one(
                  "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND id=?",
                  tenant(),
                  UUID.fromString(receipt.getOperationId()));
          conflict(row.get("state").equals("pending"));
          var expected = intent(row.get("id").toString(), binding(row), "prepare-empty");
          if (!confirms(expected, receipt, now()) || !observed.test(expected.getBinding()))
            return false;
          requireRuntimeSubject(row);
          var pool =
              store.one(
                  "SELECT * FROM shared_dsh_pool WHERE tenant_id=? AND id=?",
                  tenant(),
                  row.get("pool_id"));
          live(
              Set.of("pending", "ready").contains(pool.get("state").toString())
                  && pool.get("authorization_digest")
                      .equals(
                          inputs.authorizationSetDigest(tenant(), (UUID) row.get("member_id"))));
          store.jdbc.update(
              "UPDATE shared_dsh_pool SET state='ready' WHERE tenant_id=? AND id=?",
              tenant(),
              row.get("pool_id"));
          store.jdbc.update(
              "UPDATE shared_dsh_placement SET state='ready' WHERE tenant_id=? AND id=?",
              tenant(),
              row.get("id"));
          refreshLegacyEntry(row, expected);
          return true;
        });
  }

  // Ordinary re-login and empty-pool recovery meet at the trusted current placement.
  private void refreshLegacyEntry(Map<String, Object> row, SharedDshRuntimeIntent prepared) {
    var jobs =
        store.jdbc.queryForList(
            """
        SELECT o.id,o.intent,q.phase,q.confirmed_epoch,q.confirmed_revision,q.confirmed_auth_generation
        FROM shared_dsh_operation o JOIN shared_dsh_legacy_purge q ON q.tenant_id=o.tenant_id AND q.operation_id=o.id
        WHERE o.tenant_id=? AND o.placement_id=? AND o.target_pool=? AND o.legacy_cleanup_reserved
        """,
            tenant(),
            row.get("id"),
            row.get("pool_id"));
    if (jobs.isEmpty()) return;
    var job = jobs.getFirst();
    boolean sameBinding = Arrays.equals((byte[]) job.get("intent"), prepared.toByteArray());
    if (!sameBinding)
      store.jdbc.update(
          "UPDATE shared_dsh_operation SET intent=? WHERE tenant_id=? AND id=?",
          prepared.toByteArray(),
          tenant(),
          job.get("id"));
    boolean sameApproval =
        Objects.equals(job.get("confirmed_epoch"), number(row, "epoch"))
            && Objects.equals(job.get("confirmed_revision"), number(row, "revision"))
            && Objects.equals(job.get("confirmed_auth_generation"), number(row, "auth_generation"));
    if (!sameBinding
        || "preparing".equals(job.get("phase"))
        || ("queued".equals(job.get("phase")) && !sameApproval))
      store.jdbc.update(
          "UPDATE shared_dsh_legacy_purge SET phase='awaiting-entry' WHERE tenant_id=? AND operation_id=?",
          tenant(),
          job.get("id"));
  }

  @Override
  public SharedDshSessionBinding register(SharedDshSessionBinding requested, String parent) {
    return locked(
        () -> {
          valid(requested.getUnknownFields().asMap().isEmpty());
          if (!requested.getTenantId().equals(tenant().toString()))
            throw new AurigaException(CommonErrors.NOT_FOUND);
          UUID member = UUID.fromString(requested.getMemberId());
          var row = member(member);
          requireAuthority(row, UUID.fromString(requested.getPlatformSessionId()));
          var current = binding(row);
          live(
              requested.getEpoch() == current.getEpoch()
                  && requested.getRevision() == current.getRevision()
                  && requested.getAuthGeneration() == number(row, "auth_generation"));
          var expected =
              SharedDshSessionBinding.newBuilder()
                  .setTenantId(current.getTenantId())
                  .setMemberId(current.getMemberId())
                  .setPlacementId(current.getPlacementId())
                  .setPhysicalInstanceId(current.getPhysicalInstanceId())
                  .setMode(current.getMode())
                  .setEpoch(current.getEpoch())
                  .setRevision(current.getRevision())
                  .setAuthGeneration(number(row, "auth_generation"))
                  .setPlatformSessionId(requested.getPlatformSessionId())
                  .setSessionId(requested.getSessionId())
                  .build();
          matched(expected.equals(requested));
          UUID session = UUID.fromString(expected.getSessionId());
          live(
              store
                  .jdbc
                  .queryForList(
                      "SELECT id FROM shared_dsh_retired_session WHERE tenant_id=? AND id=?",
                      tenant(),
                      session)
                  .isEmpty());
          if (parent != null && !parent.isEmpty()) {
            var parentBinding = session(UUID.fromString(parent));
            matched(
                parentBinding.toBuilder()
                    .setSessionId(expected.getSessionId())
                    .build()
                    .equals(expected));
          }
          var existing =
              store.jdbc.queryForList(
                  "SELECT binding FROM shared_dsh_session WHERE tenant_id=? AND id=?",
                  tenant(),
                  session);
          if (!existing.isEmpty()) {
            matched(
                Arrays.equals((byte[]) existing.getFirst().get("binding"), expected.toByteArray()));
            return expected;
          }
          store.jdbc.update(
              "INSERT INTO shared_dsh_session(id,tenant_id,placement_id,binding) VALUES(?,?,?,?)",
              session,
              tenant(),
              row.get("id"),
              expected.toByteArray());
          return expected;
        });
  }

  /**
   * Ownership check for a future passive history carrier. The caller must derive the member and
   * current portal session from trusted authentication. No old binding or execution credential is
   * returned; this method must never be used for live session admission.
   */
  public void requireRetiredHistoryOwner(
      UUID memberId, UUID currentPortalSession, UUID physicalInstance, UUID sessionId) {
    locked(
        () -> {
          inputs.requireMember(tenant(), memberId);
          inputs.requireSession(tenant(), memberId, currentPortalSession);
          var rows =
              store.jdbc.queryForList(
                  "SELECT r.placement_id,r.binding FROM shared_dsh_retired_session r"
                      + " JOIN shared_dsh_placement p ON p.tenant_id=r.tenant_id AND p.id=r.placement_id"
                      + " WHERE r.tenant_id=? AND r.id=? AND p.member_id=?",
                  tenant(),
                  sessionId,
                  memberId);
          if (rows.size() != 1) throw new AurigaException(CommonErrors.NOT_FOUND);
          var row = rows.getFirst();
          SharedDshSessionBinding retired;
          try {
            retired = SharedDshSessionBinding.parseFrom((byte[]) row.get("binding"));
          } catch (com.google.protobuf.InvalidProtocolBufferException corrupt) {
            throw new AurigaException(CommonErrors.UNAVAILABLE);
          }
          if (!retired.getUnknownFields().asMap().isEmpty()
              || !retired.getTenantId().equals(tenant().toString())
              || !retired.getMemberId().equals(memberId.toString())
              || !retired.getPlacementId().equals(row.get("placement_id").toString())
              || !retired.getPhysicalInstanceId().equals(physicalInstance.toString())
              || !retired.getSessionId().equals(sessionId.toString()))
            throw new AurigaException(CommonErrors.NOT_FOUND);
          return null;
        });
  }

  /** Always recheck current authority, not just registration bytes. */
  public SharedDshSessionBinding resolveSession(UUID id) {
    return locked(
        () -> {
          var registered = session(id);
          var current =
              resolve(
                  UUID.fromString(registered.getMemberId()),
                  UUID.fromString(registered.getPlacementId()),
                  UUID.fromString(registered.getPlatformSessionId()));
          live(
              current.binding().getEpoch() == registered.getEpoch()
                  && current.binding().getRevision() == registered.getRevision()
                  && current.authGeneration() == registered.getAuthGeneration());
          return registered;
        });
  }

  private SharedDshSessionBinding session(UUID id) {
    try {
      return SharedDshSessionBinding.parseFrom(
          (byte[])
              store
                  .one(
                      "SELECT binding FROM shared_dsh_session WHERE tenant_id=? AND id=?",
                      tenant(),
                      id)
                  .get("binding"));
    } catch (com.google.protobuf.InvalidProtocolBufferException e) {
      throw new IllegalStateException(e);
    }
  }

  @Override
  public long revoke(SharedDshRevocation revocation) {
    return locked(
        () -> {
          valid(
              revocation.getSchemaVersion() == 1
                  && revocation.getRevokedAt() >= 0
                  && revocation.getRevokedAt() <= now());
          if (!revocation.getTenantId().equals(tenant().toString()))
            throw new AurigaException(CommonErrors.NOT_FOUND);
          UUID member = UUID.fromString(revocation.getMemberId());
          var row = member(member);
          if (!row.get("id").toString().equals(revocation.getPlacementId()))
            throw new AurigaException(CommonErrors.NOT_FOUND);
          live(
              number(row, "epoch") == revocation.getEpoch()
                  && number(row, "revision") == revocation.getRevision()
                  && number(row, "auth_generation") == revocation.getAuthGeneration());
          valid(
              Set.of("logout", "credential-invalid", "switch", "member-disabled")
                  .contains(revocation.getReason()));
          fence(row, revocation.getReason());
          for (var interrupted :
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_operation WHERE tenant_id=? AND placement_id=? AND"
                      + " state='failed' AND recovery_pending",
                  tenant(),
                  row.get("id"))) {
            if (interrupted.get("recovery_intent") != null)
              consume(parseIntent((byte[]) interrupted.get("recovery_intent")));
            if (interrupted.get("rollback_pool") != null
                && pool((UUID) interrupted.get("rollback_pool")).get("mode").equals("dedicated")) {
              var abandoned =
                  binding(member(member)).toBuilder()
                      .setEpoch(number(interrupted, "recovery_epoch"))
                      .setPhysicalInstanceId(interrupted.get("rollback_pool").toString())
                      .setMode(source(interrupted).getMode())
                      .build();
              requestStop(UuidV7.next(), abandoned, "credential-stop-unconfirmed");
            }
            store.jdbc.update(
                "UPDATE shared_dsh_operation SET"
                    + " recovery_stage='await-authority',recovery_intent=NULL,recovery_id=NULL,rollback_pool=NULL,recovery_epoch=?"
                    + " WHERE tenant_id=? AND id=?",
                number(member(member), "epoch"),
                tenant(),
                interrupted.get("id"));
          }
          var active =
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_operation WHERE tenant_id=? AND placement_id=? AND"
                      + " state NOT IN ('succeeded','failed')",
                  tenant(),
                  row.get("id"));
          if (!active.isEmpty()) for (var op : active) failLocked(op, "revoked");
          else if (revocation.getReason().equals("logout")
              && row.get("state").equals("ready")
              && pool((UUID) row.get("pool_id")).get("state").equals("ready")) {
            var current =
                store.one(
                    "UPDATE shared_dsh_placement SET state='ready' WHERE tenant_id=? AND id=? RETURNING *",
                    tenant(),
                    row.get("id"));
            refreshLegacyEntry(
                current, intent(current.get("id").toString(), binding(current), "prepare-empty"));
          }
          return number(member(member), "revision");
        });
  }

  private void fence(Map<String, Object> row) {
    fence(row, "switch");
  }

  private void fence(Map<String, Object> row, String reason) {
    store.jdbc.update(
        "UPDATE shared_dsh_placement SET"
            + " epoch=epoch+1,revision=revision+1,auth_generation=auth_generation+1,state='unavailable'"
            + " WHERE tenant_id=? AND id=?",
        tenant(),
        row.get("id"));
    var next = member((UUID) row.get("member_id"));
    emit(
        "placement.revoked",
        SharedDshRevocation.newBuilder()
            .setSchemaVersion(1)
            .setTenantId(tenant().toString())
            .setMemberId(row.get("member_id").toString())
            .setPlacementId(row.get("id").toString())
            .setEpoch(number(next, "epoch"))
            .setRevision(number(next, "revision"))
            .setAuthGeneration(number(next, "auth_generation"))
            .setReason(reason)
            .setRevokedAt(now())
            .build());
  }

  /** Caller must have admin/write and a live IAM session with strictly less than 600s step-up. */
  public UUID switchMode(
      UUID actor,
      UUID adminSession,
      UUID member,
      String target,
      long revision,
      String key,
      String reason) {
    valid(
        Set.of("shared", "dedicated").contains(target)
            && key != null
            && !key.isBlank()
            && key.length() <= 128
            && reason != null
            && !reason.isBlank()
            && reason.length() <= 512);
    return locked(
        () -> {
          inputs.requirePlacementWrite(tenant(), actor, adminSession, now());
          inputs.requireMember(tenant(), member);
          String fingerprint = member + ":" + target + ":" + revision + ":" + reason;
          var previous =
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_operation WHERE tenant_id=? AND actor_id=? AND"
                      + " idempotency_key=?",
                  tenant(),
                  actor,
                  key);
          if (!previous.isEmpty()) {
            conflict(previous.getFirst().get("fingerprint").equals(fingerprint));
            return (UUID) previous.getFirst().get("id");
          }
          var row = member(member);
          if (number(row, "revision") != revision)
            throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
          conflict(row.get("state").equals("ready") && !row.get("mode").equals(target));
          return enqueue(
              row, actor, target, key, fingerprint, "switch", reason, adminSession.toString());
        });
  }

  // Both migration and mode changes use one fenced, recoverable receipt pipeline.
  UUID rebuild(UUID member, UUID actor, String target, UUID batch, UUID adminSession) {
    return locked(
        () -> {
          var row = member(member);
          conflict(row.get("state").equals("ready"));
          return enqueue(
              row,
              actor,
              target,
              "maintenance:" + batch + ":" + member,
              batch + ":" + member + ":" + target,
              "maintenance",
              "maintenance batch " + batch,
              adminSession.toString());
        });
  }

  private UUID enqueue(
      Map<String, Object> row,
      UUID actor,
      String target,
      String key,
      String fingerprint,
      String purpose,
      String reason,
      String stepUpRef) {
    UUID member = (UUID) row.get("member_id");
    conflict(
        store
            .jdbc
            .queryForList(
                """
        SELECT 1 FROM shared_dsh_operation WHERE tenant_id=? AND placement_id=? AND legacy_cleanup_reserved
        """,
                tenant(),
                row.get("id"))
            .isEmpty());
    UUID pool = reserve(member, target), id = UuidV7.next();
    var source = binding(row);
    fence(row);
    store.jdbc.update(
        "UPDATE shared_dsh_placement SET state='switching' WHERE tenant_id=? AND id=?",
        tenant(),
        row.get("id"));
    var command = intent(id.toString(), source, "cooperative-cancel");
    store.jdbc.update(
        "INSERT INTO"
            + " shared_dsh_operation(id,tenant_id,placement_id,actor_id,idempotency_key,fingerprint,source_binding,target_pool,target_mode,action_started_at,intent,purpose)"
            + " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        id,
        tenant(),
        row.get("id"),
        actor,
        key,
        fingerprint,
        source.toByteArray(),
        pool,
        target,
        now(),
        command.toByteArray(),
        purpose);
    store.jdbc.update(
        "UPDATE shared_dsh_operation SET reason=?,step_up_ref=? WHERE tenant_id=? AND id=?",
        reason,
        stepUpRef,
        tenant(),
        id);
    audit(operation(id), "accepted", null);
    emit("runtime", command);
    return id;
  }

  private void currentResources(SharedDshBinding b, Map<String, Object> pool) {
    var view = inputs.resourceView(b);
    live(
        view.getSchemaVersion() == 1
            && view.getSource().equals("platform")
            && view.getBinding().equals(b)
            && view.getAuthorizationSetDigest().equals(pool.get("authorization_digest"))
            && view.getResourcesList().stream().allMatch(r -> r.getExpiresAt() > now()));
  }

  private Map<String, Object> pool(UUID id) {
    return store.one("SELECT * FROM shared_dsh_pool WHERE tenant_id=? AND id=?", tenant(), id);
  }

  private void consume(SharedDshRuntimeIntent command) {
    store.jdbc.update(
        "UPDATE shared_dsh_outbox SET delivered=true WHERE tenant_id=? AND kind='runtime' AND"
            + " payload=?",
        tenant(),
        command.toByteArray());
  }

  /** Only explicit pool stop receipts unlock recovery; a timeout is never a receipt. */
  public void recover() {
    locked(
        () -> {
          // A compatible older Workspace can complete initial admission while the new
          // finalizer is offline. Resume at the still non-destructive confirmation step.
          for (var row :
              store.jdbc.queryForList(
                  """
              SELECT p.* FROM shared_dsh_operation o JOIN shared_dsh_placement p
                ON p.tenant_id=o.tenant_id AND p.id=o.placement_id AND p.pool_id=o.target_pool
              JOIN shared_dsh_pool t ON t.tenant_id=p.tenant_id AND t.id=p.pool_id
              WHERE o.tenant_id=? AND o.legacy_cleanup_reserved AND p.state='ready' AND t.state='ready'
              """,
                  tenant()))
            refreshLegacyEntry(
                row, intent(row.get("id").toString(), binding(row), "prepare-empty"));
          for (var op :
              store.jdbc.queryForList(
                  """
              SELECT o.* FROM shared_dsh_legacy_purge q JOIN shared_dsh_operation o
                ON o.tenant_id=q.tenant_id AND o.id=q.operation_id
              WHERE q.tenant_id=? AND o.legacy_cleanup_reserved AND q.phase<>'confirmed' AND (q.confirmed_by IS NOT NULL OR q.inherited_job)
              """,
                  tenant())) completeLegacyPurge(op);
          for (var op :
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_operation WHERE tenant_id=? AND state NOT IN"
                      + " ('succeeded','failed')",
                  tenant())) {
            var row = placement((UUID) op.get("placement_id"));
            if (number(row, "epoch") != source(op).getEpoch() + 1
                || !row.get("state").equals("switching")) {
              failLocked(op, "revoked");
              continue;
            }
            if (op.get("action").equals("cooperative-cancel")
                && now() - number(op, "action_started_at") >= CANCEL_SECONDS) {
              requestStop((UUID) op.get("id"), readIntent(op).getBinding(), "cancel-timeout");
              next(op, readIntent(op).getBinding(), "stop-pool", "blocked");
              store.jdbc.update(
                  "UPDATE shared_dsh_operation SET failure_code='stop-unconfirmed' WHERE"
                      + " tenant_id=? AND id=?",
                  tenant(),
                  op.get("id"));
              audit(operation((UUID) op.get("id")), "blocked", "stop-unconfirmed");
            } else if (!op.get("state").equals("committing") && !legacyArchivePaused(op)) {
              emit("runtime", readIntent(op));
            }
          }
          for (var stop :
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_pool_stop WHERE tenant_id=? AND state='waiting'",
                  tenant())) emit("runtime", parseIntent((byte[]) stop.get("intent")));
          for (var stop :
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_pool_stop WHERE tenant_id=? AND state='stopped'",
                  tenant())) recoverPool((UUID) stop.get("pool_id"));
          for (var op :
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_operation WHERE tenant_id=? AND state='failed' AND"
                      + " recovery_pending AND recovery_intent IS NOT NULL",
                  tenant())) {
            var command = parseIntent((byte[]) op.get("recovery_intent"));
            if (command.getAction().equals("cooperative-cancel")
                && now() - number(op, "recovery_started_at") >= CANCEL_SECONDS) {
              String stage =
                  op.get("recovery_stage").equals("cancel-source") ? "stop-source" : "stop-target";
              recoveryNext(op, stage, command.getBinding(), "stop-pool");
            } else emit("runtime", command);
          }
          for (var done :
              store.jdbc.queryForList(
                  "SELECT id FROM shared_dsh_operation WHERE tenant_id=? AND (state='committing' OR"
                      + " (state='failed' AND recovery_pending AND recovery_stage='probe'))",
                  tenant())) {
            UUID id = (UUID) done.get("id");
            var current = operation(id);
            try {
              if (current.get("state").equals("failed")) commitRecovery(id);
              else commit(id);
            } catch (AurigaException unavailable) {
              if (unavailable.errorCode() == CommonErrors.FORBIDDEN
                  || unavailable.errorCode() == CommonErrors.UNAUTHENTICATED)
                failLocked(current, "revoked");
            } catch (IllegalStateException unavailable) {
              /* Keep the durable probe phase for the next tick. */
            }
          }
          for (var row :
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND state='pending'",
                  tenant()))
            emit("runtime", intent(row.get("id").toString(), binding(row), "prepare-empty"));
          return null;
        });
  }

  private static SharedDshRuntimeIntent parseIntent(byte[] bytes) {
    try {
      return SharedDshRuntimeIntent.parseFrom(bytes);
    } catch (com.google.protobuf.InvalidProtocolBufferException e) {
      throw new IllegalStateException(e);
    }
  }

  private void blockPool(String id) {
    UUID pool = UUID.fromString(id);
    store.jdbc.update(
        "UPDATE shared_dsh_pool SET state='blocked' WHERE tenant_id=? AND id=? AND"
            + " state<>'retired'",
        tenant(),
        pool);
    for (var row :
        store.jdbc.queryForList(
            "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND pool_id=? AND"
                + " state<>'switching'",
            tenant(),
            pool)) {
      if (!row.get("state").equals("unavailable")) fence(row, "credential-invalid");
      store.jdbc.update(
          "WITH withdrawn AS (DELETE FROM shared_dsh_session WHERE tenant_id=? AND placement_id=?"
              + " RETURNING id,tenant_id,placement_id,binding)"
              + " INSERT INTO shared_dsh_retired_session(id,tenant_id,placement_id,binding,retired_at)"
              + " SELECT id,tenant_id,placement_id,binding,? FROM withdrawn",
          tenant(),
          row.get("id"),
          now());
    }
  }

  private void requestStop(UUID operation, SharedDshBinding binding, String reason) {
    var command = intent(operation.toString(), binding, "stop-pool");
    blockPool(binding.getPhysicalInstanceId());
    store.jdbc.update(
        "INSERT INTO shared_dsh_pool_stop(id,tenant_id,pool_id,intent,reason,created_at)"
            + " VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
        operation,
        tenant(),
        UUID.fromString(binding.getPhysicalInstanceId()),
        command.toByteArray(),
        reason,
        now());
    var impact =
        SharedDshGuardianImpact.newBuilder()
            .setSchemaVersion(1)
            .setTenantId(tenant().toString())
            .setPhysicalInstanceId(binding.getPhysicalInstanceId())
            .setOperationId(operation.toString())
            .setReason(reason)
            .setScope("pool")
            .setState("blocked")
            .setObservedAt(now());
    for (var row :
        store.jdbc.queryForList(
            "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND pool_id=?",
            tenant(),
            UUID.fromString(binding.getPhysicalInstanceId()))) impact.addAffected(binding(row));
    if (impact.getAffectedCount() == 0) impact.addAffected(binding);
    emit("placement.guardian_impact", impact.build());
    emit("runtime", command);
  }

  private boolean stopped(SharedDshRuntimeReceipt receipt) {
    var rows =
        store.jdbc.queryForList(
            "SELECT * FROM shared_dsh_pool_stop WHERE tenant_id=? AND id=?",
            tenant(),
            UUID.fromString(receipt.getOperationId()));
    if (rows.isEmpty()) return false;
    var stop = rows.getFirst();
    var expected = parseIntent((byte[]) stop.get("intent"));
    if (!stop.get("state").equals("waiting")
        || receipt.getObservedAt() < number(stop, "created_at")
        || !confirms(expected, receipt, now())) return false;
    store.jdbc.update(
        "UPDATE shared_dsh_pool_stop SET receipt=?,state='stopped' WHERE tenant_id=? AND id=?",
        receipt.toByteArray(),
        tenant(),
        stop.get("id"));
    consume(expected);
    store.jdbc.update(
        "DELETE FROM shared_dsh_active WHERE tenant_id=? AND pool_id=?",
        tenant(),
        stop.get("pool_id"));
    UUID poolId = (UUID) stop.get("pool_id");
    var impact =
        SharedDshGuardianImpact.newBuilder()
            .setSchemaVersion(1)
            .setTenantId(tenant().toString())
            .setPhysicalInstanceId(poolId.toString())
            .setOperationId(receipt.getOperationId())
            .setReason(stop.get("reason").toString())
            .setScope("pool")
            .setState("stopped")
            .setObservedAt(receipt.getObservedAt());
    for (var row :
        store.jdbc.queryForList(
            "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND pool_id=?", tenant(), poolId))
      impact.addAffected(binding(row));
    if (impact.getAffectedCount() == 0) impact.addAffected(expected.getBinding());
    emit("placement.guardian_impact", impact.build());
    recoverPool(poolId);
    if (pool(poolId).get("mode").equals("dedicated")
        && store.jdbc.queryForObject(
                "SELECT count(*) FROM shared_dsh_placement WHERE tenant_id=? AND pool_id=?",
                Long.class,
                tenant(),
                poolId)
            == 0
        && store.jdbc.queryForObject(
                "SELECT count(*) FROM shared_dsh_operation WHERE tenant_id=? AND target_pool=? AND"
                    + " state NOT IN ('succeeded','failed')",
                Long.class,
                tenant(),
                poolId)
            == 0) retire(poolId);
    return true;
  }

  public static final String EMPTY_RECOVERY_CAPABILITY = "auriga.empty-shared-pool-recovery";

  /** A new stop is mandatory: pre-fencing receipts cannot reopen a contained runtime. */
  UUID startEmptyPoolRecovery(UUID actor, UUID session, UUID poolId) {
    return locked(
        () -> {
          inputs.requirePlacementWrite(tenant(), actor, session, now());
          var p = pool(poolId);
          boolean retry = "blocked".equals(p.get("state"));
          conflict("shared".equals(p.get("mode")) && (retry || "pending".equals(p.get("state"))));
          var rows = recoveryMembers(poolId);
          String memberState = retry ? "unavailable" : "pending";
          conflict(
              !rows.isEmpty() && rows.stream().allMatch(r -> memberState.equals(r.get("state"))));
          requireEmptyPlatformHistory(poolId);
          var owner =
              store.jdbc.queryForList(
                  """
          SELECT n.id,n.hello FROM shared_dsh_pool_node pn JOIN node n
            ON n.tenant_id=pn.tenant_id AND n.id=pn.node_id
          WHERE pn.tenant_id=? AND pn.pool_id=? AND NOT n.revoked AND n.schedulable AND NOT n.draining
          """,
                  tenant(),
                  poolId);
          conflict(owner.size() == 1);
          try {
            var hello = Hello.parseFrom((byte[]) owner.getFirst().get("hello"));
            conflict(SharedDshNodeRuntime.supportsEmptyRecovery(hello));
          } catch (com.google.protobuf.InvalidProtocolBufferException | NullPointerException e) {
            throw new AurigaException(CommonErrors.UNAVAILABLE);
          }
          conflict(
              store
                  .jdbc
                  .queryForList(
                      "SELECT 1 FROM shared_dsh_pool_stop WHERE tenant_id=? AND pool_id=? AND state='waiting'",
                      tenant(),
                      poolId)
                  .isEmpty());
          expirePoolRecoveries();
          conflict(
              store
                  .jdbc
                  .queryForList(
                      """
              SELECT 1 FROM shared_dsh_empty_pool_recovery WHERE tenant_id=? AND pool_id=?
                AND state IN ('stopping','preparing','committing')
              """,
                      tenant(),
                      poolId)
                  .isEmpty());
          UUID stop = UuidV7.next();
          store.jdbc.update(
              """
          INSERT INTO shared_dsh_empty_pool_recovery(tenant_id,pool_id,stop_id,node_id,actor_id,admin_session_id,state,expires_at)
          VALUES(?,?,?,?,?,?,'stopping',?)
          """,
              tenant(),
              poolId,
              stop,
              owner.getFirst().get("id"),
              actor,
              session,
              now() + 1800);
          var stopBinding = binding(rows.getFirst());
          if (retry) {
            var stops =
                store.jdbc.queryForList(
                    """
                SELECT intent,receipt FROM shared_dsh_pool_stop WHERE tenant_id=? AND pool_id=?
                  AND state='stopped' AND receipt IS NOT NULL ORDER BY created_at DESC,id DESC LIMIT 1
                """,
                    tenant(),
                    poolId);
            conflict(stops.size() == 1);
            var latest = stops.getFirst();
            try {
              var previous = parseIntent((byte[]) latest.get("intent"));
              var proof = SharedDshRuntimeReceipt.parseFrom((byte[]) latest.get("receipt"));
              conflict(confirms(previous, proof, now()));
              var binding = proof.getBinding();
              var sameMember =
                  rows.stream()
                      .map(SharedDshPlacements::binding)
                      .filter(b -> b.getPlacementId().equals(binding.getPlacementId()))
                      .findFirst()
                      .orElseThrow();
              conflict(
                  binding.getEpoch() + 1 == sameMember.getEpoch()
                      && binding.getRevision() + 1 == sameMember.getRevision()
                      && binding.equals(
                          sameMember.toBuilder()
                              .setEpoch(binding.getEpoch())
                              .setRevision(binding.getRevision())
                              .build()));
              stopBinding = binding;
            } catch (com.google.protobuf.InvalidProtocolBufferException e) {
              throw new IllegalStateException("Invalid durable stop evidence", e);
            }
          }
          requestStop(stop, stopBinding, "credential-stop-unconfirmed");
          return stop;
        });
  }

  private List<Map<String, Object>> recoveryMembers(UUID poolId) {
    return store.jdbc.queryForList(
        "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND pool_id=? ORDER BY id",
        tenant(),
        poolId);
  }

  private void requireEmptyPlatformHistory(UUID poolId) {
    conflict(
        store.jdbc.queryForObject(
                """
        SELECT (SELECT count(*) FROM shared_dsh_session s JOIN shared_dsh_placement p
          ON p.tenant_id=s.tenant_id AND p.id=s.placement_id WHERE p.tenant_id=? AND p.pool_id=?)
         + (SELECT count(*) FROM shared_dsh_retired_session s JOIN shared_dsh_placement p
          ON p.tenant_id=s.tenant_id AND p.id=s.placement_id WHERE p.tenant_id=? AND p.pool_id=?)
         + (SELECT count(*) FROM shared_dsh_active WHERE tenant_id=? AND pool_id=?)
        """,
                Long.class,
                tenant(),
                poolId,
                tenant(),
                poolId,
                tenant(),
                poolId)
            == 0);
  }

  private EmptySharedPoolRecoveryIntent parseEmptyRecovery(Map<String, Object> row) {
    try {
      return EmptySharedPoolRecoveryIntent.parseFrom((byte[]) row.get("intent"));
    } catch (com.google.protobuf.InvalidProtocolBufferException e) {
      throw new IllegalStateException("Invalid durable pool recovery intent", e);
    }
  }

  private void expirePoolRecoveries() {
    store.jdbc.update(
        """
        UPDATE shared_dsh_empty_pool_recovery SET state='expired'
        WHERE tenant_id=? AND state IN ('stopping','preparing','committing') AND expires_at<=?
        """,
        tenant(),
        now());
  }

  Optional<EmptySharedPoolRecoveryIntent> pendingEmptyPoolRecovery(UUID node) {
    return locked(
        () -> {
          expirePoolRecoveries();
          var found =
              store.jdbc.queryForList(
                  """
          SELECT r.*,s.receipt FROM shared_dsh_empty_pool_recovery r JOIN shared_dsh_pool_stop s
            ON s.tenant_id=r.tenant_id AND s.id=r.stop_id
          WHERE r.tenant_id=? AND r.node_id=? AND r.state IN ('stopping','preparing','committing') AND s.state='stopped'
          ORDER BY r.last_dispatch_at NULLS FIRST,r.stop_id
          """,
                  tenant(),
                  node);
          for (var row : found) {
            try {
              var command = pendingRecoveryCommand(node, row);
              if (command.isPresent()) {
                store.jdbc.update(
                    "UPDATE shared_dsh_empty_pool_recovery SET last_dispatch_at=? WHERE tenant_id=? AND stop_id=?",
                    now(),
                    tenant(),
                    row.get("stop_id"));
                return command;
              }
            } catch (AurigaException e) {
              if (e.errorCode() == CommonErrors.INTERNAL) throw e;
              // A temporarily unavailable authority for one pool cannot stall other pools.
            }
          }
          return Optional.empty();
        });
  }

  private Optional<EmptySharedPoolRecoveryIntent> pendingRecoveryCommand(
      UUID node, Map<String, Object> row) {
    UUID poolId = (UUID) row.get("pool_id"), stop = (UUID) row.get("stop_id");
    requireEmptyPlatformHistory(poolId);
    if (row.get("intent") != null) {
      if (!stoppedPoolRecoveryIsCurrent((UUID) row.get("request_id"), node)) {
        store.jdbc.update(
            "UPDATE shared_dsh_empty_pool_recovery SET state='superseded' WHERE tenant_id=? AND stop_id=?",
            tenant(),
            stop);
        return Optional.empty();
      }
      return Optional.of(parseEmptyRecovery(row));
    }
    // The fenced node stream has no browser principal. The exact stop and actor
    // were already approved by live admin step-up at request creation.
    var source = stoppedPoolRecoverySource(poolId, stop);
    conflict(node.equals(source.node()));
    var b =
        EmptySharedPoolRecoveryIntent.newBuilder().setSchemaVersion(1).setNodeId(node.toString());
    try {
      b.setStop(SharedDshRuntimeReceipt.parseFrom((byte[]) row.get("receipt")));
    } catch (com.google.protobuf.InvalidProtocolBufferException e) {
      throw new IllegalStateException("Invalid durable pool stop receipt", e);
    }
    var p = pool(poolId);
    for (var current : recoveryMembers(poolId)) {
      var old = binding(current);
      var candidate =
          old.toBuilder().setEpoch(old.getEpoch() + 1).setRevision(old.getRevision() + 1).build();
      inputs.requireMember(tenant(), (UUID) current.get("member_id"));
      var view = inputs.resourceView(candidate);
      live(
          view.getBinding().equals(candidate)
              && "platform".equals(view.getSource())
              && view.getAuthorizationSetDigest().equals(p.get("authorization_digest")));
      b.addCandidates(view);
    }
    UUID request = recordStoppedPoolRecovery((UUID) row.get("actor_id"), poolId, stop, source);
    var command = b.setRequestId(request.toString()).build();
    store.jdbc.update(
        "UPDATE shared_dsh_empty_pool_recovery SET request_id=?,intent=?,state='preparing' WHERE tenant_id=? AND stop_id=?",
        request,
        command.toByteArray(),
        tenant(),
        stop);
    return Optional.of(command);
  }

  boolean acceptEmptyPoolRecovery(
      UUID node, EmptySharedPoolRecoveryIntent sent, EmptySharedPoolRecoveryReceipt reply) {
    return locked(
        () -> {
          if (!sent.equals(reply.getIntent())) return false;
          UUID request = UUID.fromString(sent.getRequestId());
          var found =
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_empty_pool_recovery WHERE tenant_id=? AND node_id=? AND request_id=? AND state IN ('preparing','committing') AND expires_at>?",
                  tenant(),
                  node,
                  request,
                  now());
          if (found.size() != 1
              || !sent.equals(parseEmptyRecovery(found.getFirst()))
              || !stoppedPoolRecoveryIsCurrent(request, node)) return false;
          var recovery = found.getFirst();
          UUID poolId = (UUID) recovery.get("pool_id");
          requireEmptyPlatformHistory(poolId);
          for (var view : sent.getCandidatesList()) {
            var candidate = view.getBinding();
            inputs.requireMember(tenant(), UUID.fromString(candidate.getMemberId()));
            live(inputs.resourceView(candidate).equals(view));
          }
          if (!sent.getCommit()) {
            store.jdbc.update(
                "UPDATE shared_dsh_empty_pool_recovery SET intent=?,state='committing' WHERE tenant_id=? AND request_id=?",
                sent.toBuilder().setCommit(true).build().toByteArray(),
                tenant(),
                request);
            return true;
          }
          for (var view : sent.getCandidatesList()) {
            var b = view.getBinding();
            UUID placementId = UUID.fromString(b.getPlacementId());
            int updated =
                store.jdbc.update(
                    """
            UPDATE shared_dsh_placement SET epoch=?,revision=?,auth_generation=auth_generation+1,state='pending'
            WHERE tenant_id=? AND pool_id=? AND id=? AND epoch=? AND revision=? AND state='unavailable'
            """,
                    b.getEpoch(),
                    b.getRevision(),
                    tenant(),
                    poolId,
                    placementId,
                    b.getEpoch() - 1,
                    b.getRevision() - 1);
            conflict(updated == 1);
            var prepare = intent(placementId.toString(), b, "prepare-empty");
            // This placement already occupies the target. Its separate cleanup must now
            // require the recovered generation's entry evidence instead of the old one.
            store.jdbc.update(
                """
                UPDATE shared_dsh_operation o SET intent=? WHERE o.tenant_id=? AND o.placement_id=?
                AND o.target_pool=? AND o.legacy_cleanup_reserved AND o.purpose='maintenance' AND o.state='succeeded'
                AND o.action='prepare-empty' AND EXISTS (SELECT 1 FROM shared_dsh_legacy_purge q
                  WHERE q.tenant_id=o.tenant_id AND q.operation_id=o.id AND q.phase<>'confirmed')
                """,
                prepare.toByteArray(),
                tenant(),
                placementId,
                poolId);
            store.jdbc.update(
                """
                UPDATE shared_dsh_legacy_purge q SET phase='preparing' FROM shared_dsh_operation o
                WHERE q.tenant_id=? AND o.tenant_id=q.tenant_id AND q.operation_id=o.id
                AND o.placement_id=? AND o.target_pool=? AND o.legacy_cleanup_reserved AND q.phase<>'confirmed'
                """,
                tenant(),
                placementId,
                poolId);
            emit("runtime", prepare);
          }
          store.jdbc.update(
              "UPDATE shared_dsh_pool SET state='pending' WHERE tenant_id=? AND id=? AND state='blocked'",
              tenant(),
              poolId);
          store.jdbc.update(
              "UPDATE shared_dsh_empty_pool_recovery SET state='succeeded' WHERE tenant_id=? AND request_id=?",
              tenant(),
              request);
          return true;
        });
  }

  /** Records separate recovery authorization; does not dispatch or reopen a pool. */
  public UUID requestStoppedPoolRecovery(UUID actor, UUID adminSession, UUID poolId, UUID stopId) {
    return locked(
        () -> {
          inputs.requirePlacementWrite(tenant(), actor, adminSession, now());
          return recordStoppedPoolRecovery(
              actor, poolId, stopId, stoppedPoolRecoverySource(poolId, stopId));
        });
  }

  // Called under the tenant lock, with browser authorization or the matching durable approval.
  private UUID recordStoppedPoolRecovery(
      UUID actor, UUID poolId, UUID stopId, PoolRecoverySource source) {
    UUID id = UuidV7.next();
    int inserted =
        store.jdbc.update(
            "INSERT INTO shared_dsh_pool_recovery_request"
                + "(tenant_id,id,pool_id,stop_id,node_id,actor_id,requested_at,stop_receipt,member_snapshot)"
                + " VALUES(?,?,?,?,?,?,?,?,?::jsonb) ON CONFLICT DO NOTHING",
            tenant(),
            id,
            poolId,
            stopId,
            source.node(),
            actor,
            now(),
            source.receipt(),
            source.snapshot());
    if (inserted == 1) return id;
    var existing =
        store.jdbc.queryForList(
            "SELECT id FROM shared_dsh_pool_recovery_request"
                + " WHERE tenant_id=? AND pool_id=? AND stop_id=? AND node_id=? AND actor_id=?"
                + " AND stop_receipt=? AND member_snapshot=?::jsonb",
            tenant(),
            poolId,
            stopId,
            source.node(),
            actor,
            source.receipt(),
            source.snapshot());
    conflict(existing.size() == 1);
    return (UUID) existing.getFirst().get("id");
  }

  /** Revalidate an existing request before a later node dispatch or acknowledgement. */
  public boolean stoppedPoolRecoveryIsCurrent(UUID request, UUID node) {
    return locked(
        () -> {
          var rows =
              store.jdbc.queryForList(
                  "SELECT pool_id,stop_id FROM shared_dsh_pool_recovery_request"
                      + " WHERE tenant_id=? AND id=? AND node_id=?",
                  tenant(),
                  request,
                  node);
          if (rows.size() != 1) return false;
          var row = rows.getFirst();
          PoolRecoverySource current;
          try {
            current =
                stoppedPoolRecoverySource((UUID) row.get("pool_id"), (UUID) row.get("stop_id"));
          } catch (AurigaException unavailable) {
            return false;
          }
          return node.equals(current.node())
              && !store
                  .jdbc
                  .queryForList(
                      "SELECT id FROM shared_dsh_pool_recovery_request WHERE tenant_id=? AND id=? AND node_id=?"
                          + " AND stop_receipt=? AND member_snapshot=?::jsonb",
                      tenant(),
                      request,
                      node,
                      current.receipt(),
                      current.snapshot())
                  .isEmpty();
        });
  }

  private record PoolRecoverySource(UUID node, byte[] receipt, String snapshot) {}

  // Caller holds the tenant lock.
  private PoolRecoverySource stoppedPoolRecoverySource(UUID poolId, UUID stopId) {
    var p = pool(poolId);
    conflict("shared".equals(p.get("mode")) && "blocked".equals(p.get("state")));
    var stops =
        store.jdbc.queryForList(
            "SELECT s.* FROM shared_dsh_pool_stop s WHERE s.tenant_id=? AND s.pool_id=?"
                + " AND NOT EXISTS (SELECT 1 FROM shared_dsh_pool_stop w WHERE w.tenant_id=s.tenant_id"
                + " AND w.pool_id=s.pool_id AND w.state='waiting') ORDER BY s.created_at DESC,s.id DESC LIMIT 1",
            tenant(),
            poolId);
    conflict(!stops.isEmpty() && stopId.equals(stops.getFirst().get("id")));
    var stop = stops.getFirst();
    conflict("stopped".equals(stop.get("state")) && stop.get("receipt") != null);
    var command = parseIntent((byte[]) stop.get("intent"));
    try {
      conflict(
          command.getAction().equals("stop-pool")
              && command.getOperationId().equals(stopId.toString())
              && command.getBinding().getTenantId().equals(tenant().toString())
              && command.getBinding().getPhysicalInstanceId().equals(poolId.toString()));
      var proof = SharedDshRuntimeReceipt.parseFrom((byte[]) stop.get("receipt"));
      conflict(
          proof.getObservedAt() >= number(stop, "created_at") && confirms(command, proof, now()));
    } catch (com.google.protobuf.InvalidProtocolBufferException corrupt) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
    var owners =
        store.jdbc.queryForList(
            "SELECT pn.node_id FROM shared_dsh_pool_node pn JOIN node n"
                + " ON n.tenant_id=pn.tenant_id AND n.id=pn.node_id WHERE pn.tenant_id=? AND pn.pool_id=?"
                + " AND NOT n.revoked AND n.schedulable AND NOT n.draining",
            tenant(),
            poolId);
    conflict(owners.size() == 1);
    var node = owners.getFirst().get("node_id");
    var rows =
        store.jdbc.queryForList(
            "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND pool_id=? ORDER BY id",
            tenant(),
            poolId);
    conflict(!rows.isEmpty() && rows.stream().allMatch(r -> "unavailable".equals(r.get("state"))));
    conflict(
        store
            .jdbc
            .queryForList(
                "SELECT o.id FROM shared_dsh_operation o JOIN shared_dsh_placement p"
                    + " ON p.tenant_id=o.tenant_id AND p.id=o.placement_id WHERE o.tenant_id=?"
                    + " AND (p.pool_id=? OR o.target_pool=? OR o.rollback_pool=?)"
                    + " AND (o.state NOT IN ('succeeded','failed') OR o.recovery_pending)"
                    // A held legacy source can wait for its stopped target to recover.
                    // It is not a live member of that pool and must not advance here.
                    + " AND NOT (p.pool_id<>? AND o.target_pool IS NOT DISTINCT FROM ?"
                    + " AND o.rollback_pool IS NULL AND o.purpose='maintenance'"
                    + " AND o.state='blocked' AND o.action='discard-sessions'"
                    + " AND o.failure_code IS NOT DISTINCT FROM 'recovery-required'"
                    + " AND o.source_stopped AND NOT o.sessions_discarded"
                    + " AND o.archive_id IS NULL AND NOT o.recovery_pending)",
                tenant(),
                poolId,
                poolId,
                poolId,
                poolId,
                poolId)
            .isEmpty());
    var snapshot =
        WorkspaceService.JSON.writeValueAsString(
            rows.stream()
                .map(
                    r ->
                        Map.of(
                            "binding",
                            SharedDshEvents.binding(binding(r)),
                            "authGeneration",
                            number(r, "auth_generation")))
                .toList());
    return new PoolRecoverySource((UUID) node, (byte[]) stop.get("receipt"), snapshot);
  }

  private void recoverPool(UUID id) {
    var p = pool(id);
    if (p.get("state").equals("retired")) return;
    if (store.jdbc.queryForObject(
            "SELECT count(*) FROM shared_dsh_pool_stop WHERE tenant_id=? AND pool_id=? AND"
                + " state='waiting'",
            Long.class,
            tenant(),
            id)
        > 0) return;
    for (var row :
        store.jdbc.queryForList(
            "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND pool_id=? AND"
                + " state='unavailable'",
            tenant(),
            id)) {
      if (store.jdbc.queryForObject(
              "SELECT count(*) FROM shared_dsh_operation WHERE tenant_id=? AND placement_id=? AND"
                  + " recovery_pending",
              Long.class,
              tenant(),
              row.get("id"))
          > 0) continue;
      try {
        prepareMember(row);
      } catch (AurigaException e) {
        if (e.errorCode() == CommonErrors.INTERNAL) throw e;
      } catch (IllegalStateException unavailable) {
        // A confirmed stop survives authority outages; no ready transition is made.
      }
    }
  }

  private void prepareMember(Map<String, Object> row) {
    var p = pool((UUID) row.get("pool_id"));
    if (p.get("state").equals("retired")) return;
    // A whole-pool stop proves quiescence, never permission to run again.
    if (p.get("mode").equals("shared") && p.get("state").equals("blocked")) return;
    if (p.get("state").equals("blocked")
        && (store.jdbc.queryForObject(
                    "SELECT count(*) FROM shared_dsh_pool_stop WHERE tenant_id=? AND pool_id=? AND"
                        + " state='stopped'",
                    Long.class,
                    tenant(),
                    p.get("id"))
                == 0
            || store.jdbc.queryForObject(
                    "SELECT count(*) FROM shared_dsh_pool_stop WHERE tenant_id=? AND pool_id=? AND"
                        + " state='waiting'",
                    Long.class,
                    tenant(),
                    p.get("id"))
                > 0)) return;
    UUID member = (UUID) row.get("member_id");
    requireRuntimeSubject(row);
    var view = inputs.resourceView(binding(row));
    live(
        view.getBinding().equals(binding(row))
            && view.getAuthorizationSetDigest().equals(p.get("authorization_digest"))
            && p.get("authorization_digest").equals(inputs.authorizationSetDigest(tenant(), member))
            && view.getResourcesList().stream().allMatch(r -> r.getExpiresAt() > now()));
    store.jdbc.update(
        "UPDATE shared_dsh_pool SET state='pending' WHERE tenant_id=? AND id=? AND state='blocked'",
        tenant(),
        p.get("id"));
    store.jdbc.update(
        "UPDATE shared_dsh_placement SET state='pending' WHERE tenant_id=? AND id=?",
        tenant(),
        row.get("id"));
    emit("runtime", intent(row.get("id").toString(), binding(row), "prepare-empty"));
  }

  private static SharedDshRuntimeIntent readIntent(Map<String, Object> op) {
    try {
      return SharedDshRuntimeIntent.parseFrom((byte[]) op.get("intent"));
    } catch (com.google.protobuf.InvalidProtocolBufferException e) {
      throw new IllegalStateException(e);
    }
  }

  private void next(Map<String, Object> op, SharedDshBinding binding, String action, String state) {
    var command = intent(op.get("id").toString(), binding, action);
    store.jdbc.update(
        "UPDATE shared_dsh_outbox SET delivered=true WHERE tenant_id=? AND kind='runtime' AND"
            + " payload=?",
        tenant(),
        op.get("intent"));
    store.jdbc.update(
        "UPDATE shared_dsh_operation SET"
            + " intent=?,action=?,state=?,action_started_at=?,failure_code=NULL WHERE tenant_id=?"
            + " AND id=?",
        command.toByteArray(),
        action,
        state,
        now(),
        tenant(),
        op.get("id"));
    emit("runtime", command);
  }

  /** Legacy home is not a pool workspace. Never dispatch generic discard/archive against it. */
  private static boolean legacyArchivePaused(Map<String, Object> op) {
    return "maintenance".equals(op.get("purpose"))
        && "blocked".equals(op.get("state"))
        && "discard-sessions".equals(op.get("action"))
        && "recovery-required".equals(op.get("failure_code"))
        && Boolean.TRUE.equals(op.get("source_stopped"));
  }

  /** Continue only the explicitly selected member into an empty shared workspace. */
  void proceedWithoutLegacyData(UUID actor, UUID session, UUID plan, UUID id) {
    locked(
        () -> {
          inputs.requirePlacementWrite(tenant(), actor, session, now());
          var op = operation(id);
          var candidates =
              store.jdbc.queryForList(
                  """
          SELECT i.* FROM shared_dsh_maintenance m
          JOIN instance i ON i.tenant_id=m.tenant_id AND i.id=m.legacy_instance_id
            AND i.owner_id=m.member_id
          WHERE m.tenant_id=? AND m.batch_id=? AND m.operation_id=? AND i.node_id IS NOT NULL
          """,
                  tenant(),
                  plan,
                  id);
          if (candidates.size() != 1) throw new AurigaException(CommonErrors.NOT_FOUND);
          var old = candidates.getFirst();
          conflict(legacyArchivePaused(op) && "shared".equals(op.get("target_mode")));
          conflict(
              store
                  .jdbc
                  .queryForList(
                      """
                      SELECT 1 FROM shared_dsh_legacy_archive_request q WHERE q.tenant_id=? AND q.operation_id=?
                        AND q.expires_at>=? AND (q.attempts<3 OR q.next_attempt_at>=?)
                        AND NOT EXISTS (SELECT 1 FROM shared_dsh_legacy_archive a
                          WHERE a.tenant_id=q.tenant_id AND a.operation_id=q.operation_id)
                      """,
                      tenant(),
                      id,
                      now(),
                      now())
                  .isEmpty());
          var node = (UUID) old.get("node_id");
          long generation = number(old, "generation");
          conflict(
              new SharedDshNodeRuntime(store, this).mayArchiveParkedLegacy(node, id, generation));
          var row = placement((UUID) op.get("placement_id"));
          var targetPool = pool((UUID) op.get("target_pool"));
          var member = (UUID) row.get("member_id");
          inputs.requireMember(tenant(), member);
          // Do not consume the parked stop state while the existing target itself needs recovery.
          live(
              "shared".equals(targetPool.get("mode"))
                  && "ready".equals(targetPool.get("state"))
                  && targetPool
                      .get("authorization_digest")
                      .equals(inputs.authorizationSetDigest(tenant(), member)));
          store.jdbc.update(
              "INSERT INTO shared_dsh_legacy_purge(tenant_id,operation_id,legacy_instance_id,node_id,stopped_generation,actor_id,requested_at) VALUES(?,?,?,?,?,?,?)",
              tenant(),
              id,
              old.get("id"),
              node,
              generation,
              actor,
              now());
          discard(row);
          store.jdbc.update(
              "UPDATE shared_dsh_operation SET sessions_discarded=true WHERE tenant_id=? AND id=?",
              tenant(),
              id);
          var fresh = target(op, row);
          var prepare = intent(fresh.getPlacementId(), fresh, "prepare-empty");
          store.jdbc.update(
              "UPDATE shared_dsh_placement SET pool_id=?,mode='shared',state='pending' WHERE tenant_id=? AND id=?",
              targetPool.get("id"),
              tenant(),
              row.get("id"));
          store.jdbc.update(
              "UPDATE shared_dsh_operation SET intent=?,action='prepare-empty',state='succeeded',legacy_cleanup_reserved=true,failure_code=NULL,action_started_at=? WHERE tenant_id=? AND id=?",
              prepare.toByteArray(),
              now(),
              tenant(),
              id);
          emit("runtime", prepare);
          audit(operation(id), "fresh-shared-authorized", null);
          return null;
        });
  }

  void confirmLegacyPurge(UUID actor, UUID session, UUID plan, UUID id, UUID instance) {
    locked(
        () -> {
          inputs.requirePlacementWrite(tenant(), actor, session, now());
          var op = operation(id);
          var rows =
              store.jdbc.queryForList(
                  """
              SELECT q.* FROM shared_dsh_legacy_purge q JOIN shared_dsh_maintenance m
                ON m.tenant_id=q.tenant_id AND m.operation_id=q.operation_id
              WHERE q.tenant_id=? AND m.batch_id=? AND q.operation_id=? AND q.legacy_instance_id=?
              """,
                  tenant(),
                  plan,
                  id,
                  instance);
          if (rows.isEmpty()) throw new AurigaException(CommonErrors.NOT_FOUND);
          var approval = rows.getFirst();
          var jobs =
              store.jdbc.queryForList(
                  """
              SELECT j.* FROM workspace_job j JOIN instance i ON i.id=j.instance_id AND i.tenant_id=j.tenant_id
              WHERE j.tenant_id=? AND j.instance_id=? AND j.kind='legacy-purge'
                AND j.generation=? AND i.generation=j.generation AND i.node_id=? AND i.deleted AND i.purge_data
              """,
                  tenant(),
                  instance,
                  number(approval, "stopped_generation") + 1,
                  approval.get("node_id"));
          var row = placement((UUID) op.get("placement_id"));
          var target = binding(row);
          if (Objects.equals(approval.get("confirmed_epoch"), target.getEpoch())
              && Objects.equals(approval.get("confirmed_revision"), target.getRevision())
              && Objects.equals(
                  approval.get("confirmed_auth_generation"), number(row, "auth_generation"))
              && (jobs.isEmpty() || !Boolean.TRUE.equals(jobs.getFirst().get("failed"))))
            return null;
          conflict(
              "succeeded".equals(op.get("state"))
                  && Boolean.TRUE.equals(op.get("legacy_cleanup_reserved"))
                  && Set.of("awaiting-entry", "failed", "queued").contains(approval.get("phase"))
                  && "ready".equals(row.get("state"))
                  && "ready".equals(pool((UUID) row.get("pool_id")).get("state"))
                  && readIntent(op).getBinding().equals(target));
          UUID member = (UUID) row.get("member_id");
          inputs.requireMember(tenant(), member);
          live(
              pool((UUID) row.get("pool_id"))
                  .get("authorization_digest")
                  .equals(inputs.authorizationSetDigest(tenant(), member)));
          var tickets =
              store.jdbc.queryForList(
                  """
              SELECT jti FROM shared_dsh_open WHERE tenant_id=? AND member_id=? AND binding=?
                AND created_at>=? AND auth_generation=? ORDER BY created_at DESC
              """,
                  UUID.class,
                  tenant(),
                  member,
                  target.toByteArray(),
                  number(approval, "requested_at"),
                  number(row, "auth_generation"));
          UUID ticket =
              tickets.stream()
                  .filter(entry::servedMemberPage)
                  .findFirst()
                  .orElseThrow(() -> new AurigaException(CommonErrors.CONFLICT));
          store.jdbc.update(
              """
              UPDATE shared_dsh_legacy_purge SET phase='queued',confirmed_by=?,confirmed_at=?,entry_ticket_id=?,confirmed_epoch=?,confirmed_revision=?,confirmed_auth_generation=?
              WHERE tenant_id=? AND operation_id=?
              """,
              actor,
              now(),
              ticket,
              target.getEpoch(),
              target.getRevision(),
              number(row, "auth_generation"),
              tenant(),
              id);
          if (jobs.isEmpty()) {
            queueApprovedLegacyPurge(approval, actor);
          } else {
            // A previously queued or exhausted command keeps its original instance and generation.
            conflict(jobs.size() == 1);
            store.jdbc.update(
                "UPDATE workspace_job SET attempts=0,done=false,failed=false,dispatched_session=NULL,last_error=NULL,due_at=? WHERE tenant_id=? AND id=?",
                WorkspaceStore.time(clock.instant()),
                tenant(),
                jobs.getFirst().get("id"));
          }
          audit(op, "legacy-purge-confirmed", null);
          return null;
        });
  }

  private void completeLegacyPurge(Map<String, Object> op) {
    UUID id = (UUID) op.get("id");
    boolean absent =
        Boolean.TRUE.equals(
            store.jdbc.queryForObject(
                """
        SELECT EXISTS (SELECT 1 FROM shared_dsh_legacy_purge q JOIN instance i
          ON i.tenant_id=q.tenant_id AND i.id=q.legacy_instance_id AND i.node_id=q.node_id
          WHERE q.tenant_id=? AND q.operation_id=? AND (q.confirmed_by IS NOT NULL OR q.inherited_job)
            AND i.deleted AND i.purge_data AND i.phase='absent' AND i.deletion_event_sent
            AND i.observed_generation=i.generation AND i.generation=q.stopped_generation+1)
        """,
                Boolean.class,
                tenant(),
                id));
    if (!absent) return;
    store.jdbc.update(
        "UPDATE shared_dsh_legacy_purge SET phase='confirmed' WHERE tenant_id=? AND operation_id=?",
        tenant(),
        id);
    store.jdbc.update(
        "UPDATE shared_dsh_maintenance SET state='succeeded' WHERE tenant_id=? AND operation_id=?",
        tenant(),
        id);
    store.jdbc.update(
        "UPDATE shared_dsh_operation SET legacy_cleanup_reserved=false WHERE tenant_id=? AND id=?",
        tenant(),
        id);
    audit(op, "succeeded", null);
  }

  private void queueApprovedLegacyPurge(Map<String, Object> approval, UUID actor) {
    UUID oldId = (UUID) approval.get("legacy_instance_id");
    var old = store.instance(oldId);
    long generation = number(approval, "stopped_generation");
    var prior = WorkspaceService.spec(old);
    conflict(
        Objects.equals(old.get("node_id"), approval.get("node_id"))
            && Boolean.TRUE.equals(old.get("shared_rebuild_hold"))
            && !Boolean.TRUE.equals(old.get("purge_data"))
            && !Boolean.TRUE.equals(old.get("ready"))
            && !Boolean.TRUE.equals(old.get("restart_pending"))
            && "stopped".equals(old.get("phase"))
            && number(old, "generation") == generation
            && number(old, "observed_generation") == generation
            && prior.getGeneration() == generation
            && prior.getDesired() == DesiredState.DESIRED_STATE_STOPPED);
    var next = prior.toBuilder().setGeneration(generation + 1).clearSecrets().build();
    store.jdbc.update(
        "UPDATE instance SET spec=?,generation=? WHERE tenant_id=? AND id=?",
        next.toByteArray(),
        next.getGeneration(),
        tenant(),
        oldId);
    store.jdbc.update(
        "INSERT INTO instance_spec(id,tenant_id,instance_id,generation,spec,created_at) VALUES(?,?,?,?,?,?)",
        UuidV7.next(),
        tenant(),
        oldId,
        next.getGeneration(),
        next.toByteArray(),
        WorkspaceStore.time(clock.instant()));
    WorkspaceAdmin.queueDeletion(
        store, old, next.getGeneration(), true, actor, clock, "legacy-purge");
  }

  /** Receives the real stop result from the original node; parks before unsupported file work. */
  boolean legacyStopReceipt(SharedDshRuntimeReceipt receipt) {
    return receipt(receipt, true);
  }

  public boolean receipt(SharedDshRuntimeReceipt receipt) {
    return receipt(receipt, false);
  }

  private boolean receipt(SharedDshRuntimeReceipt receipt, boolean parkLegacy) {
    recover();
    return locked(
        () -> {
          if (!uuid(receipt.getOperationId())) return false;
          UUID id = UUID.fromString(receipt.getOperationId());
          var recovery =
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_operation WHERE tenant_id=? AND recovery_id=? AND"
                      + " recovery_pending",
                  tenant(),
                  id);
          if (!recovery.isEmpty())
            return !parkLegacy && recoveryReceipt(recovery.getFirst(), receipt);
          var rows =
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_operation WHERE tenant_id=? AND id=?", tenant(), id);
          if (rows.isEmpty()) return !parkLegacy && stopped(receipt);
          var op = rows.getFirst();
          if (legacyArchivePaused(op)) return false;
          if (parkLegacy
              && (!"maintenance".equals(op.get("purpose"))
                  || !"stop-pool".equals(op.get("action")))) return false;
          if (op.get("state").equals("failed")) return !parkLegacy && stopped(receipt);
          if (Set.of("succeeded", "committing").contains(op.get("state").toString())) return false;
          var expected = readIntent(op);
          boolean matches =
              receipt.getSchemaVersion() == 1
                  && receipt.getBinding().equals(expected.getBinding())
                  && receipt.getAction().equals(expected.getAction())
                  && receipt.getObservedAt() >= number(op, "action_started_at")
                  && receipt.getObservedAt() <= now()
                  && uuid(receipt.getReceiptId());
          if (matches
              && receipt.getOutcome().equals("unconfirmed")
              && expected.getAction().equals("prepare-empty")) {
            failLocked(op, "prepare-failed");
            try {
              retryRecovery(id);
            } catch (AurigaException | IllegalStateException unavailable) {
              /* The failed state remains durable until authority returns. */
            }
            return true;
          }
          if (!matches || !confirms(expected, receipt, now())) return false;
          var row = placement((UUID) op.get("placement_id"));
          if (number(row, "epoch") != source(op).getEpoch() + 1
              || !row.get("state").equals("switching")) return false;
          consume(expected);
          switch (expected.getAction()) {
            case "cooperative-cancel" -> {
              if (source(op).getMode() == DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED) {
                requestStop(id, expected.getBinding(), "credential-stop-unconfirmed");
                next(op, expected.getBinding(), "stop-pool", "draining");
              } else next(op, expected.getBinding(), "discard-sessions", "preparing");
            }
            case "stop-pool" -> {
              if (!stopped(receipt)) return false;
              store.jdbc.update(
                  "UPDATE shared_dsh_operation SET source_stopped=true WHERE tenant_id=? AND id=?",
                  tenant(),
                  id);
              if (source(op).getMode() == DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED)
                retire(UUID.fromString(source(op).getPhysicalInstanceId()));
              if (parkLegacy) {
                var waiting = intent(id.toString(), expected.getBinding(), "discard-sessions");
                store.jdbc.update(
                    "UPDATE shared_dsh_operation SET intent=?,action='discard-sessions',state='blocked',"
                        + "failure_code='recovery-required',action_started_at=? WHERE tenant_id=? AND id=?",
                    waiting.toByteArray(),
                    now(),
                    tenant(),
                    id);
                audit(operation(id), "blocked", "recovery-required");
              } else next(op, expected.getBinding(), "discard-sessions", "preparing");
            }
            case "discard-sessions" -> {
              discard(row);
              store.jdbc.update(
                  "UPDATE shared_dsh_operation SET sessions_discarded=true WHERE tenant_id=? AND"
                      + " id=?",
                  tenant(),
                  id);
              next(op, expected.getBinding(), "archive-reset", "preparing");
            }
            case "archive-reset" -> {
              store.jdbc.update(
                  "UPDATE shared_dsh_operation SET archive_id=?,archive_expires_at=? WHERE"
                      + " tenant_id=? AND id=?",
                  UUID.fromString(receipt.getArchiveId()),
                  receipt.getArchiveExpiresAt(),
                  tenant(),
                  id);
              next(op, target(op, row), "prepare-empty", "preparing");
            }
            case "prepare-empty" ->
                store.jdbc.update(
                    "UPDATE shared_dsh_operation SET state='committing' WHERE tenant_id=? AND id=?",
                    tenant(),
                    id);
            default -> {
              return false;
            }
          }
          return true;
        });
  }

  private void discard(Map<String, Object> row) {
    store.jdbc.update(
        "DELETE FROM shared_dsh_session WHERE tenant_id=? AND placement_id=?",
        tenant(),
        row.get("id"));
    store.jdbc.update(
        "DELETE FROM shared_dsh_active WHERE tenant_id=? AND member_id=?",
        tenant(),
        row.get("member_id"));
  }

  private void retire(UUID pool) {
    store.jdbc.update(
        "UPDATE shared_dsh_pool SET state='retired' WHERE tenant_id=? AND id=?", tenant(), pool);
    store.jdbc.update(
        "UPDATE shared_dsh_pool_stop SET state='retired' WHERE tenant_id=? AND pool_id=? AND"
            + " state='stopped'",
        tenant(),
        pool);
  }

  private void failLocked(Map<String, Object> op, String code) {
    if (Set.of("succeeded", "failed").contains(op.get("state").toString())) return;
    consume(readIntent(op));
    var row = placement((UUID) op.get("placement_id"));
    fence(row, "switch");
    store.jdbc.update(
        "UPDATE shared_dsh_operation SET"
            + " state='failed',failure_code=?,recovery_pending=true,recovery_stage='await-authority',recovery_intent=NULL"
            + " WHERE tenant_id=? AND id=?",
        code,
        tenant(),
        op.get("id"));
    store.jdbc.update(
        "UPDATE shared_dsh_operation SET recovery_epoch=? WHERE tenant_id=? AND id=?",
        number(placement((UUID) op.get("placement_id")), "epoch"),
        tenant(),
        op.get("id"));
    audit(operation((UUID) op.get("id")), "failed", code);
  }

  /**
   * Trusted adapter can report definitive preparation failure; silence/unconfirmed stop is not
   * failure proof.
   */
  public void failOperation(UUID id, String code) {
    valid(Set.of("prepare-failed", "revoked", "recovery-required").contains(code));
    locked(
        () -> {
          failLocked(operation(id), code);
          return null;
        });
  }

  public void retryRecovery(UUID id) {
    locked(
        () -> {
          var op = operation(id);
          conflict(op.get("state").equals("failed"));
          if (!Boolean.TRUE.equals(op.get("recovery_pending"))
              || !op.get("recovery_stage").equals("await-authority")) return null;
          inputs.requireMember(tenant(), UUID.fromString(source(op).getMemberId()));
          recoveryNext(op, "cancel-source", source(op), "cooperative-cancel");
          return null;
        });
  }

  private void recoveryNext(
      Map<String, Object> op, String stage, SharedDshBinding binding, String action) {
    if (op.get("recovery_intent") != null) consume(parseIntent((byte[]) op.get("recovery_intent")));
    UUID id = UuidV7.next();
    var command = intent(id.toString(), binding, action);
    store.jdbc.update(
        "UPDATE shared_dsh_operation SET"
            + " recovery_id=?,recovery_stage=?,recovery_intent=?,recovery_started_at=? WHERE"
            + " tenant_id=? AND id=?",
        id,
        stage,
        command.toByteArray(),
        now(),
        tenant(),
        op.get("id"));
    if (action.equals("stop-pool")) requestStop(id, binding, "credential-stop-unconfirmed");
    else emit("runtime", command);
  }

  private SharedDshBinding abandonedTarget(Map<String, Object> op) {
    return source(op).toBuilder()
        .setEpoch(source(op).getEpoch() + 1)
        .setRevision(source(op).getRevision() + 1)
        .setPhysicalInstanceId(op.get("target_pool").toString())
        .setMode(mode(op.get("target_mode").toString()))
        .build();
  }

  private boolean recoveryReceipt(Map<String, Object> op, SharedDshRuntimeReceipt receipt) {
    if (op.get("recovery_intent") == null
        || number(placement((UUID) op.get("placement_id")), "epoch")
            != number(op, "recovery_epoch")) return false;
    var expected = parseIntent((byte[]) op.get("recovery_intent"));
    if (receipt.getObservedAt() < number(op, "recovery_started_at")
        || !confirms(expected, receipt, now())) return false;
    consume(expected);
    String stage = op.get("recovery_stage").toString();
    var row = placement((UUID) op.get("placement_id"));
    switch (stage) {
      case "cancel-source" -> {
        if (source(op).getMode() == DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED
            || pool(UUID.fromString(source(op).getPhysicalInstanceId()))
                .get("state")
                .equals("blocked")) recoveryNext(op, "stop-source", source(op), "stop-pool");
        else recoveryNext(op, "discard", source(op), "discard-sessions");
      }
      case "stop-source" -> {
        if (!stopped(receipt)) return false;
        if (source(op).getMode() == DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED)
          retire(UUID.fromString(source(op).getPhysicalInstanceId()));
        recoveryNext(op, "discard", source(op), "discard-sessions");
      }
      case "discard" -> {
        discard(row);
        store.jdbc.update(
            "UPDATE shared_dsh_operation SET sessions_discarded=true WHERE tenant_id=? AND id=?",
            tenant(),
            op.get("id"));
        recoveryNext(op, "archive", source(op), "archive-reset");
      }
      case "archive" -> {
        store.jdbc.update(
            "UPDATE shared_dsh_operation SET archive_id=?,archive_expires_at=? WHERE tenant_id=?"
                + " AND id=?",
            UUID.fromString(receipt.getArchiveId()),
            receipt.getArchiveExpiresAt(),
            tenant(),
            op.get("id"));
        if (op.get("target_mode").equals("dedicated"))
          recoveryNext(op, "stop-target", abandonedTarget(op), "stop-pool");
        else recoveryNext(op, "cancel-target", abandonedTarget(op), "cooperative-cancel");
      }
      case "stop-target", "cancel-target" -> {
        if (stage.equals("stop-target")) {
          if (!stopped(receipt)) return false;
          if (op.get("target_mode").equals("dedicated")) retire((UUID) op.get("target_pool"));
        }
        UUID rollback = reserve((UUID) row.get("member_id"), mode(source(op).getMode()));
        store.jdbc.update(
            "UPDATE shared_dsh_operation SET rollback_pool=? WHERE tenant_id=? AND id=?",
            rollback,
            tenant(),
            op.get("id"));
        var binding =
            binding(row).toBuilder()
                .setPhysicalInstanceId(rollback.toString())
                .setMode(source(op).getMode())
                .build();
        recoveryNext(op, "prepare", binding, "prepare-empty");
      }
      case "prepare" ->
          store.jdbc.update(
              "UPDATE shared_dsh_operation SET recovery_stage='probe',recovery_intent=NULL WHERE"
                  + " tenant_id=? AND id=?",
              tenant(),
              op.get("id"));
      default -> {
        return false;
      }
    }
    return true;
  }

  public boolean commitRecovery(UUID id) {
    return locked(
        () -> {
          var op = operation(id);
          conflict(op.get("state").equals("failed"));
          if (!Boolean.TRUE.equals(op.get("recovery_pending"))) return true;
          conflict(op.get("recovery_stage").equals("probe"));
          var row = placement((UUID) op.get("placement_id"));
          live(number(row, "epoch") == number(op, "recovery_epoch"));
          inputs.requireMember(tenant(), (UUID) row.get("member_id"));
          var p = pool((UUID) op.get("rollback_pool"));
          live(
              Set.of("pending", "ready").contains(p.get("state").toString())
                  && p.get("authorization_digest")
                      .equals(
                          inputs.authorizationSetDigest(tenant(), (UUID) row.get("member_id"))));
          var b =
              binding(row).toBuilder()
                  .setMode(source(op).getMode())
                  .setPhysicalInstanceId(p.get("id").toString())
                  .build();
          currentResources(b, p);
          if (!entry.ready(b)) return false;
          store.jdbc.update(
              "UPDATE shared_dsh_pool SET state='ready' WHERE tenant_id=? AND id=?",
              tenant(),
              p.get("id"));
          store.jdbc.update(
              "UPDATE shared_dsh_placement SET pool_id=?,mode=?,state='ready' WHERE tenant_id=? AND"
                  + " id=?",
              p.get("id"),
              mode(source(op).getMode()),
              tenant(),
              row.get("id"));
          store.jdbc.update(
              "UPDATE shared_dsh_operation SET recovery_pending=false,recovery_id=NULL WHERE"
                  + " tenant_id=? AND id=?",
              tenant(),
              id);
          if (op.get("purpose").equals("maintenance")) {
            // Rollback creates a fresh empty placement too; the fenced legacy instance is no
            // longer an assigned runtime and must not retain its old scheduling reservation.
            store.jdbc.update(
                "UPDATE instance SET deleted=true,ready=false,purge_data=false,deletion_event_sent=false WHERE tenant_id=? AND id IN (SELECT legacy_instance_id FROM shared_dsh_maintenance WHERE tenant_id=? AND operation_id=?)",
                tenant(),
                tenant(),
                id);
          }
          audit(operation(id), "rolled-back", op.get("failure_code").toString());
          return true;
        });
  }

  private static SharedDshBinding source(Map<String, Object> op) {
    try {
      return SharedDshBinding.parseFrom((byte[]) op.get("source_binding"));
    } catch (com.google.protobuf.InvalidProtocolBufferException e) {
      throw new IllegalStateException(e);
    }
  }

  private SharedDshBinding target(Map<String, Object> op, Map<String, Object> row) {
    return binding(row).toBuilder()
        .setPhysicalInstanceId(op.get("target_pool").toString())
        .setMode(mode(op.get("target_mode").toString()))
        .build();
  }

  /** Called after prepare receipt; restart-safe, and success requires a normal page probe. */
  public boolean commit(UUID id) {
    return locked(
        () -> {
          var op = operation(id);
          if (op.get("state").equals("succeeded")) return true;
          if (op.get("state").equals("failed")) throw new AurigaException(REVOKED);
          if (op.get("action").equals("stop-pool")) throw new AurigaException(STOP_UNCONFIRMED);
          if (source(op).getMode() == DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED
              && !Boolean.TRUE.equals(op.get("source_stopped")))
            throw new AurigaException(STOP_UNCONFIRMED);
          conflict(
              op.get("state").equals("committing")
                  && Boolean.TRUE.equals(op.get("sessions_discarded"))
                  && op.get("archive_id") != null);
          var row =
              store.one(
                  "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND id=?",
                  tenant(),
                  op.get("placement_id"));
          live(
              row.get("state").equals("switching")
                  && number(row, "epoch") == source(op).getEpoch() + 1);
          var pool =
              store.one(
                  "SELECT * FROM shared_dsh_pool WHERE tenant_id=? AND id=?",
                  tenant(),
                  op.get("target_pool"));
          inputs.requireMember(tenant(), (UUID) row.get("member_id"));
          live(
              Set.of("pending", "ready").contains(pool.get("state").toString())
                  && pool.get("authorization_digest")
                      .equals(
                          inputs.authorizationSetDigest(tenant(), (UUID) row.get("member_id"))));
          currentResources(target(op, row), pool);
          if (!entry.ready(target(op, row))) return false;
          store.jdbc.update(
              "UPDATE shared_dsh_pool SET state='ready' WHERE tenant_id=? AND id=?",
              tenant(),
              op.get("target_pool"));
          int changed =
              store.jdbc.update(
                  "UPDATE shared_dsh_placement SET pool_id=?,mode=?,state='ready' WHERE tenant_id=?"
                      + " AND id=? AND epoch=? AND revision=? AND state='switching'",
                  op.get("target_pool"),
                  op.get("target_mode"),
                  tenant(),
                  row.get("id"),
                  number(row, "epoch"),
                  number(row, "revision"));
          conflict(changed == 1);
          store.jdbc.update(
              "UPDATE shared_dsh_operation SET state='succeeded',failure_code=NULL WHERE"
                  + " tenant_id=? AND id=?",
              tenant(),
              id);
          if (op.get("purpose").equals("maintenance")) {
            store.jdbc.update(
                "UPDATE instance SET"
                    + " deleted=true,ready=false,purge_data=false,deletion_event_sent=false WHERE"
                    + " tenant_id=? AND id IN (SELECT legacy_instance_id FROM"
                    + " shared_dsh_maintenance WHERE tenant_id=? AND operation_id=?)",
                tenant(),
                tenant(),
                id);
            store.jdbc.update(
                "UPDATE shared_dsh_maintenance SET state='succeeded' WHERE tenant_id=? AND"
                    + " operation_id=?",
                tenant(),
                id);
          }
          audit(operation(id), "succeeded", null);
          return true;
        });
  }

  /** Only the current authenticated NodeControl holder may call these adapters. */
  public void admit(UUID node, UUID holder, SharedDshSessionBinding binding, String task) {
    tasks.admit(node, holder, binding, task);
  }

  public void release(UUID node, SharedDshSessionBinding binding, String task) {
    tasks.release(node, binding, task);
  }

  public void memory(UUID node, UUID holder, long connectedAt, SharedDshPoolMemorySample sample) {
    tasks.memory(node, holder, connectedAt, sample);
  }

  public void admit(UUID member, UUID platformSession, UUID task) {
    locked(
        () -> {
          var row = member(member);
          requireAuthority(row, platformSession);
          var existing =
              store.jdbc.queryForList(
                  "SELECT task_id FROM shared_dsh_active WHERE tenant_id=? AND member_id=?",
                  tenant(),
                  member);
          if (!existing.isEmpty()) {
            conflict(existing.getFirst().get("task_id").equals(task));
            return null;
          }
          var pool =
              store.one(
                  "SELECT * FROM shared_dsh_pool WHERE tenant_id=? AND id=?",
                  tenant(),
                  row.get("pool_id"));
          long active =
              store.jdbc.queryForObject(
                  "SELECT count(*) FROM shared_dsh_active WHERE tenant_id=? AND pool_id=?",
                  Long.class,
                  tenant(),
                  row.get("pool_id"));
          conflict(
              number(pool, "memory_percent") < 80
                  && active < (row.get("mode").equals("shared") ? ACTIVE : 1));
          store.jdbc.update(
              "INSERT INTO shared_dsh_active(tenant_id,member_id,pool_id,task_id) VALUES(?,?,?,?)",
              tenant(),
              member,
              row.get("pool_id"),
              task);
          return null;
        });
  }

  public void release(UUID member, UUID task) {
    locked(
        () ->
            store.jdbc.update(
                "DELETE FROM shared_dsh_active WHERE tenant_id=? AND member_id=? AND task_id=?",
                tenant(),
                member,
                task));
  }

  /** Only trusted node reports, never browser supplied telemetry. */
  public void memory(UUID pool, int percent) {
    valid(percent >= 0 && percent <= 100);
    locked(
        () ->
            store.jdbc.update(
                "UPDATE shared_dsh_pool SET memory_percent=? WHERE tenant_id=? AND id=?",
                percent,
                tenant(),
                pool));
  }

  public List<Delivery> pending() {
    return pending(false, null);
  }

  public List<Delivery> pendingRuntime(UUID after) {
    return pending(true, after);
  }

  private List<Delivery> pending(boolean runtimeOnly, UUID after) {
    String query =
        runtimeOnly
            ? "SELECT * FROM shared_dsh_outbox WHERE tenant_id=? AND NOT delivered AND kind='runtime'"
                + " AND (?::uuid IS NULL OR id>?) ORDER BY id LIMIT 100"
            : "SELECT * FROM shared_dsh_outbox WHERE tenant_id=? AND NOT delivered ORDER BY created_at,id LIMIT 100";
    Object[] args = runtimeOnly ? new Object[] {tenant(), after, after} : new Object[] {tenant()};
    return store.tx(
        () ->
            store.jdbc.queryForList(query, args).stream()
                .map(
                    r ->
                        new Delivery(
                            (UUID) r.get("id"),
                            r.get("kind").toString(),
                            (byte[]) r.get("payload")))
                .toList());
  }

  public void delivered(UUID id) {
    store.tx(
        () ->
            store.jdbc.update(
                "UPDATE shared_dsh_outbox SET delivered=true WHERE tenant_id=? AND id=?",
                tenant(),
                id));
  }

  @Override
  public SharedDshResourceView resourceView(SharedDshBinding requested) {
    return locked(
        () -> {
          if (!requested.getTenantId().equals(tenant().toString()))
            throw new AurigaException(CommonErrors.NOT_FOUND);
          var row = member(UUID.fromString(requested.getMemberId()));
          if (!binding(row).equals(requested)) {
            // Candidate snapshots do not modify the published view of the current placement.
            for (var recovery :
                store.jdbc.queryForList(
                    """
                SELECT * FROM shared_dsh_empty_pool_recovery
                WHERE tenant_id=? AND pool_id=? AND state IN ('preparing','committing') AND expires_at>?
                """,
                    tenant(),
                    row.get("pool_id"),
                    now())) {
              if (!stoppedPoolRecoveryIsCurrent(
                  (UUID) recovery.get("request_id"), (UUID) recovery.get("node_id"))) continue;
              for (var candidate : parseEmptyRecovery(recovery).getCandidatesList()) {
                if (candidate.getBinding().equals(requested)) {
                  inputs.requireMember(tenant(), UUID.fromString(requested.getMemberId()));
                  live(inputs.resourceView(requested).equals(candidate));
                  return candidate;
                }
              }
            }
            matched(false);
          }
          requireRuntimeSubject(row);
          var view = inputs.resourceView(requested);
          valid(
              view.getSchemaVersion() == 1
                  && view.getBinding().equals(requested)
                  && view.getSource().equals("platform"));
          UUID viewId = UUID.fromString(view.getViewId());
          live(
              view.getAuthorizationSetDigest()
                      .equals(
                          inputs.authorizationSetDigest(
                              tenant(), UUID.fromString(requested.getMemberId())))
                  && view.getResourcesList().stream().allMatch(r -> r.getExpiresAt() > now()));
          store.jdbc.update(
              "INSERT INTO shared_dsh_resource_view(tenant_id,placement_id,view_id,payload)"
                  + " VALUES(?,?,?,?) ON CONFLICT(tenant_id,placement_id) DO UPDATE SET"
                  + " view_id=excluded.view_id,payload=excluded.payload,report=NULL",
              tenant(),
              row.get("id"),
              viewId,
              view.toByteArray());
          return view;
        });
  }

  @Override
  public long reportResource(SharedDshResourceReport report) {
    return locked(
        () -> {
          valid(
              report.getSchemaVersion() == 1
                  && report.getObservedAt() >= 0
                  && report.getObservedAt() <= now());
          valid(Set.of("ready", "rejected", "stopped").contains(report.getStatus()));
          valid(
              Set.of(
                      "verified",
                      "expired",
                      "revoked",
                      "authorization-mismatch",
                      "cleanup-unconfirmed")
                  .contains(report.getReason()));
          valid(!report.getStatus().equals("ready") || report.getReason().equals("verified"));
          var b = report.getBinding();
          if (!b.getTenantId().equals(tenant().toString()))
            throw new AurigaException(CommonErrors.NOT_FOUND);
          var row = member(UUID.fromString(b.getMemberId()));
          matched(binding(row).equals(b) && b.getTenantId().equals(tenant().toString()));
          var expected =
              store.one(
                  "SELECT * FROM shared_dsh_resource_view WHERE tenant_id=? AND placement_id=?",
                  tenant(),
                  row.get("id"));
          matched(expected.get("view_id").toString().equals(report.getViewId()));
          if (Arrays.equals(report.toByteArray(), (byte[]) expected.get("report")))
            return number(row, "revision");
          if (report.getStatus().equals("ready")) {
            var live = inputs.resourceView(b);
            live(
                Arrays.equals(live.toByteArray(), (byte[]) expected.get("payload"))
                    && live.getResourcesList().stream().allMatch(r -> r.getExpiresAt() > now())
                    && live.getAuthorizationSetDigest()
                        .equals(
                            inputs.authorizationSetDigest(
                                tenant(), UUID.fromString(b.getMemberId()))));
          }
          store.jdbc.update(
              "UPDATE shared_dsh_resource_view SET report=? WHERE tenant_id=? AND placement_id=?",
              report.toByteArray(),
              tenant(),
              row.get("id"));
          emit("placement.resource_reported", report);
          if (!report.getStatus().equals("ready")) {
            String reason =
                switch (report.getReason()) {
                  case "revoked", "authorization-mismatch" -> "resource-revoked";
                  case "cleanup-unconfirmed" -> "credential-stop-unconfirmed";
                  default -> "resource-expired";
                };
            requestStop(UuidV7.next(), b, reason);
          }
          return number(member(UUID.fromString(b.getMemberId())), "revision");
        });
  }

  /** Node ownership is checked by SharedDshNodeRuntime inside the session fence. */
  public void nodeGuardian(SharedDshGuardianImpact received) {
    var ordered = received.toBuilder().clearAffected();
    received.getAffectedList().stream()
        .sorted(Comparator.comparing(SharedDshBinding::getPlacementId))
        .forEach(ordered::addAffected);
    final var impact = ordered.build();
    locked(
        () -> {
          valid(
              impact.getSchemaVersion() == 1
                  && impact.getTenantId().equals(tenant().toString())
                  && impact.getScope().equals("pool")
                  && Set.of("stopping", "stopped", "blocked").contains(impact.getState())
                  && impact.getObservedAt() >= 0
                  && impact.getObservedAt() <= now()
                  && auriga.workspace.domain.SharedDshPolicy.uuid(impact.getOperationId())
                  && Set.of(
                          "resource-expired",
                          "resource-revoked",
                          "credential-invalid",
                          "credential-stop-unconfirmed",
                          "cancel-timeout",
                          "cleanup-unconfirmed",
                          "crash")
                      .contains(impact.getReason()));
          UUID operation = UUID.fromString(impact.getOperationId());
          UUID pool = UUID.fromString(impact.getPhysicalInstanceId());
          var prior =
              store.jdbc.queryForList(
                  "SELECT payload FROM shared_dsh_node_guardian WHERE tenant_id=? AND operation_id=?",
                  tenant(),
                  operation);
          if (!prior.isEmpty()) {
            try {
              var previous =
                  SharedDshGuardianImpact.parseFrom((byte[]) prior.getFirst().get("payload"));
              matched(
                  previous.toBuilder()
                          .clearState()
                          .build()
                          .equals(impact.toBuilder().clearState().build())
                      && (previous.getState().equals(impact.getState())
                          || !previous.getState().equals("stopped")));
              if (!previous.equals(impact))
                store.jdbc.update(
                    "UPDATE shared_dsh_node_guardian SET payload=? WHERE tenant_id=? AND operation_id=?",
                    impact.toByteArray(),
                    tenant(),
                    operation);
            } catch (com.google.protobuf.InvalidProtocolBufferException e) {
              throw new IllegalStateException(e);
            }
            return null;
          }
          var rows =
              store.jdbc.queryForList(
                  "SELECT * FROM shared_dsh_placement WHERE tenant_id=? AND pool_id=?",
                  tenant(),
                  pool);
          matched(!rows.isEmpty() && rows.size() == impact.getAffectedCount());
          var seen = new HashSet<String>();
          for (var affected : impact.getAffectedList()) {
            matched(
                affected.getTenantId().equals(tenant().toString())
                    && affected.getPhysicalInstanceId().equals(pool.toString())
                    && seen.add(affected.getPlacementId()));
            var row =
                rows.stream()
                    .filter(r -> r.get("id").toString().equals(affected.getPlacementId()))
                    .findFirst()
                    .orElseThrow(() -> new AurigaException(CommonErrors.NOT_FOUND));
            if (!binding(row).equals(affected)) {
              var saved =
                  store.one(
                      "SELECT payload FROM shared_dsh_resource_view WHERE tenant_id=? AND placement_id=?",
                      tenant(),
                      row.get("id"));
              try {
                matched(
                    SharedDshResourceView.parseFrom((byte[]) saved.get("payload"))
                        .getBinding()
                        .equals(affected));
              } catch (com.google.protobuf.InvalidProtocolBufferException e) {
                throw new IllegalStateException(e);
              }
            }
          }
          store.jdbc.update(
              "INSERT INTO shared_dsh_node_guardian(tenant_id,operation_id,pool_id,payload) VALUES(?,?,?,?)",
              tenant(),
              operation,
              pool,
              impact.toByteArray());
          requestStop(operation, binding(rows.getFirst()), "credential-stop-unconfirmed");
          emit("placement.node_guardian", impact);
          return null;
        });
  }

  public Placement current(UUID member, UUID session) {
    return locked(
        () -> {
          inputs.requireMember(tenant(), member);
          inputs.requireSession(tenant(), member, session);
          var row = member(member);
          return new Placement(
              binding(row), row.get("state").toString(), number(row, "auth_generation"));
        });
  }

  public auriga.workspace.web.model.DshPlacementSwitch switchView(UUID id) {
    return store.tx(
        () -> {
          var op = operation(id);
          if (!op.get("purpose").equals("switch"))
            throw new AurigaException(CommonErrors.NOT_FOUND);
          var original = source(op);
          var view =
              new auriga.workspace.web.model.DshPlacementSwitch(
                  id,
                  UUID.fromString(original.getMemberId()),
                  auriga.workspace.web.model.DshInstanceMode.fromValue(mode(original.getMode())),
                  auriga.workspace.web.model.DshInstanceMode.fromValue(
                      op.get("target_mode").toString()),
                  auriga.workspace.web.model.DshPlacementSwitch.StateEnum.fromValue(
                      op.get("state").toString()),
                  original.getRevision() + 1,
                  Boolean.TRUE.equals(op.get("sessions_discarded")));
          if (op.get("failure_code") != null)
            view.setFailureCode(
                auriga.workspace.web.model.DshPlacementSwitch.FailureCodeEnum.fromValue(
                    op.get("failure_code").toString()));
          return view;
        });
  }
}
