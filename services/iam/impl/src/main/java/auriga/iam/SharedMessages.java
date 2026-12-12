package auriga.iam;

import static auriga.iam.SharedTaskTokens.*;

import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.contracts.iam.v1.*;
import auriga.contracts.node.v1.DshInstanceMode;
import auriga.contracts.node.v1.SharedDshSessionBinding;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.function.Predicate;
import tools.jackson.databind.node.ObjectNode;

/** Stable member/native identity; every operation still rechecks current K/member authority. */
final class SharedMessages {
  private final IamStore store;
  private final SharedTasks tasks;
  private final IamNetworkAuthority network;
  private final IamNetworkPolicyRevision policy;
  private final Clock clock;
  private final Predicate<UUID> installation;

  SharedMessages(IamStore store, SharedTasks tasks, IamNetworkAuthority network, Clock clock) {
    this(store, tasks, network, clock, tenant -> true);
  }

  SharedMessages(
      IamStore store,
      SharedTasks tasks,
      IamNetworkAuthority network,
      Clock clock,
      Predicate<UUID> installation) {
    this.store = store;
    this.tasks = tasks;
    this.network = network;
    this.policy = new IamNetworkPolicyRevision(store);
    this.clock = clock;
    this.installation = installation;
  }

  SharedMessageContext open(OpenSharedMessageContextRequest r) {
    requireInstallation();
    validate(r.getCapability());
    uuid(r.getAuthenticatedNodeId());
    uuid(r.getOperationId());
    uuid(r.getBootId());
    uuid(r.getNativeBindingId());
    if (!IamNetworkAuthority.validNumber(r.getNativeBindingRevision(), false)
        || !MESSAGE.equals(r.getCapability().getAudience())
        || !tasks
            .authorize(
                AuthorizeSharedCapabilityRequest.newBuilder()
                    .setCapability(r.getCapability())
                    .build())
            .getActive()) denied();
    var binding = r.getCapability().getBinding();
    var expiry = tasks.messageBinding(binding, r.getCapability().getScopes(0));
    var result =
        store.tx(
            () -> {
              // Same allocator lock as ordinary devices: no duplicate addresses across identity
              // classes.
              store.lock("network-authority");
              store.lock("shared-message:" + r.getOperationId());
              if (tasks.platformSystemRuntime(binding)) return openPlatformAgent(r, expiry);
              var saved = store.get("shared_message_context", r.getOperationId(), true);
              if (saved != null) {
                if (saved.path("revoked").asBoolean()) denied();
                var context = decode(saved);
                if (!context.getBinding().equals(binding)
                    || !context.getAuthenticatedNodeId().equals(r.getAuthenticatedNodeId())
                    || !context.getBootId().equals(r.getBootId())
                    || !context.getNativeBindingId().equals(r.getNativeBindingId())
                    || !context.getNativeBindingRevision().equals(r.getNativeBindingRevision()))
                  denied();
                return context;
              }
              var jdbc = store.networkJdbc();
              String nativeKey = nativeKey(r);
              if (!jdbc.queryForList(
                      "SELECT id FROM iam.shared_message_context WHERE tenant_id=? AND native_key=?",
                      TenantContext.require(),
                      nativeKey)
                  .isEmpty()) throw new AurigaException(CommonErrors.CONFLICT);
              String sessionKey = Secrets.hash(bindingJson(binding).toString());
              // A new trusted native incarnation permanently fences retained old operations.
              jdbc.update(
                  "UPDATE iam.shared_message_context SET data=jsonb_set(data,'{revoked}','true'::jsonb) WHERE tenant_id=? AND session_key=? AND data->>'revoked'='false'",
                  TenantContext.require(),
                  sessionKey);
              return allocate(r, expiry, nativeKey, sessionKey, false);
            });
    // Ownership may change during allocation; saved identity never grants a lease.
    tasks.messageBinding(result.getBinding(), r.getCapability().getScopes(0));
    return result.toBuilder().setPolicyRevision(store.tx(policy::current).longValue()).build();
  }

  private SharedMessageContext openPlatformAgent(
      OpenSharedMessageContextRequest r, Instant expiry) {
    var jdbc = store.networkJdbc();
    UUID partition = TenantContext.require();
    UUID subject = uuid(r.getCapability().getBinding().getMemberId());
    // A system endpoint cannot fall back to the legacy per-session transport after migration.
    if (Boolean.TRUE.equals(
        jdbc.queryForObject(
            "SELECT EXISTS(SELECT 1 FROM iam.platform_system_network_address WHERE tenant_id=? AND agent_id=? AND endpoint_id IS NOT NULL)",
            Boolean.class,
            partition,
            subject))) denied();
    var current =
        jdbc.query(
            """
        SELECT message_context_id FROM iam.platform_system_agent
        WHERE tenant_id=? AND id=? FOR UPDATE
        """,
            (row, index) -> row.getObject(1, UUID.class),
            partition,
            subject);
    if (current.size() != 1) denied();
    UUID contextId = current.getFirst();
    if (contextId == null) return allocatePlatformAgent(r, expiry, partition, subject, true);

    var saved = store.get("shared_message_context", contextId.toString(), true);
    if (saved == null || saved.path("revoked").asBoolean()) denied();
    var previous = decode(saved);
    if (!previous.getAuthenticatedNodeId().equals(r.getAuthenticatedNodeId())
        || previous.getConnectionEpoch() < 1) denied();
    var binding = r.getCapability().getBinding();
    var anchor = previous.getBinding();
    if (!anchor.toBuilder().setSessionId(binding.getSessionId()).build().equals(binding)) {
      if (!newPlatformGeneration(previous.getBinding(), binding)) denied();
      jdbc.update(
          """
          UPDATE iam.shared_message_context SET data=jsonb_set(data,'{revoked}','true'::jsonb)
          WHERE tenant_id=? AND data->'binding'->>'memberId'=?
            AND data->'binding'->>'placementId'=? AND data->>'revoked'='false'
          """,
          partition,
          anchor.getMemberId(),
          anchor.getPlacementId());
      return allocatePlatformAgent(r, expiry, partition, subject, true);
    }
    if (!anchor.equals(binding)) {
      var sessions =
          jdbc.query(
              """
          SELECT data::text FROM iam.shared_message_context
          WHERE tenant_id=? AND session_key=? AND data->>'revoked'='false' FOR UPDATE
          """,
              (row, index) -> Json.read(row.getString(1)),
              partition,
              platformSessionKey(binding));
      if (sessions.isEmpty()) return allocatePlatformAgent(r, expiry, partition, subject, false);
      saved = sessions.getFirst();
      previous = decode(saved);
      if (!previous.getBinding().equals(binding)
          || !previous.getAuthenticatedNodeId().equals(r.getAuthenticatedNodeId())
          || previous.getConnectionEpoch() < 1) denied();
    }
    var renewed = previous.toBuilder();
    if (previous.getBootId().equals(r.getBootId())) {
      if ((!previous.getContextId().equals(r.getOperationId())
              && !previous.getOperationId().equals(r.getOperationId()))
          || !previous.getNativeBindingId().equals(r.getNativeBindingId())
          || !previous.getNativeBindingRevision().equals(r.getNativeBindingRevision())) denied();
    } else {
      // Retaining every boot and operation prevents an old, still-valid signed call taking over.
      recordJoin(partition, subject, r);
      renewed
          .setConnectionEpoch(Math.addExact(previous.getConnectionEpoch(), 1))
          .setOperationId(r.getOperationId())
          .setBootId(r.getBootId())
          .setNativeBindingId(r.getNativeBindingId())
          .setNativeBindingRevision(r.getNativeBindingRevision())
          .setChannelNonce(UUID.randomUUID().toString());
    }
    if (!previous.getBootId().equals(r.getBootId())
        || !Instant.parse(previous.getExpiresAt()).isAfter(clock.instant().plusSeconds(900)))
      renewed.setExpiresAt(timestamp(expiry));
    var joined = renewed.build();
    if (!joined.equals(previous)) {
      saved.put("wire", Base64.getEncoder().encodeToString(joined.toByteArray()));
      store.save("shared_message_context", saved);
      jdbc.update(
          "UPDATE iam.shared_message_context SET expires_at=? WHERE tenant_id=? AND lookup_key=?",
          java.sql.Timestamp.from(expiry),
          partition,
          joined.getContextId());
    }
    return joined;
  }

  private SharedMessageContext allocatePlatformAgent(
      OpenSharedMessageContextRequest r,
      Instant expiry,
      UUID partition,
      UUID subject,
      boolean anchor) {
    recordJoin(partition, subject, r);
    var joined =
        allocate(r, expiry, nativeKey(r), platformSessionKey(r.getCapability().getBinding()), true);
    if (anchor
        && store
                .networkJdbc()
                .update(
                    "UPDATE iam.platform_system_agent SET message_context_id=? WHERE tenant_id=? AND id=?",
                    uuid(joined.getContextId()),
                    partition,
                    subject)
            != 1) denied();
    return joined;
  }

  private static String platformSessionKey(SharedDshSessionBinding binding) {
    return Secrets.hash("platform-system-agent:" + bindingJson(binding));
  }

  private static boolean newPlatformGeneration(
      SharedDshSessionBinding previous, SharedDshSessionBinding current) {
    return current.getEpoch() > previous.getEpoch()
        && current.getRevision() > previous.getRevision()
        && current.getAuthGeneration() > previous.getAuthGeneration()
        && !current.getSessionId().equals(previous.getSessionId())
        && current.equals(
            previous.toBuilder()
                .setEpoch(current.getEpoch())
                .setRevision(current.getRevision())
                .setAuthGeneration(current.getAuthGeneration())
                .setSessionId(current.getSessionId())
                .build());
  }

  private void recordJoin(UUID partition, UUID subject, OpenSharedMessageContextRequest r) {
    var binding = r.getCapability().getBinding();
    var boot = uuid(r.getBootId());
    if (store
            .networkJdbc()
            .update(
                """
        INSERT INTO iam.platform_system_agent_join
          (tenant_id,agent_id,boot_id,operation_id,session_id,placement_epoch)
        SELECT ?,?,?,?,?,? WHERE NOT EXISTS (
          SELECT 1 FROM iam.platform_system_agent_join
          WHERE tenant_id=? AND agent_id=? AND boot_id=? AND placement_epoch<>?
        ) ON CONFLICT DO NOTHING
        """,
                partition,
                subject,
                boot,
                uuid(r.getOperationId()),
                uuid(binding.getSessionId()),
                binding.getEpoch(),
                partition,
                subject,
                boot,
                binding.getEpoch())
        != 1) denied();
  }

  private SharedMessageContext allocate(
      OpenSharedMessageContextRequest r,
      Instant expiry,
      String nativeKey,
      String sessionKey,
      boolean systemAgent) {
    var jdbc = store.networkJdbc();
    UUID partition = TenantContext.require();
    IamNetworkAuthority.ensureRealm(jdbc);
    var nodes =
        jdbc.query(
            """
        UPDATE iam.network_realm SET next_node=next_node+1
        WHERE tenant_id=? AND next_node<=18446744073709551615
        RETURNING realm::text,(next_node-1)::text
        """,
            (row, index) -> List.of(row.getString(1), row.getString(2)),
            partition);
    if (nodes.size() != 1) throw new AurigaException(CommonErrors.UNAVAILABLE);
    var binding = r.getCapability().getBinding();
    var context =
        SharedMessageContext.newBuilder()
            .setBinding(binding)
            .setContextId(r.getOperationId())
            .setOperationId(r.getOperationId())
            .setAuthenticatedNodeId(r.getAuthenticatedNodeId())
            .setBootId(r.getBootId())
            .setNativeBindingId(r.getNativeBindingId())
            .setNativeBindingRevision(r.getNativeBindingRevision())
            .setRealm(nodes.getFirst().get(0))
            .setNode(nodes.getFirst().get(1))
            .setIncarnation(UUID.randomUUID().toString())
            .setChannelNonce(UUID.randomUUID().toString())
            .setSourceBinding(UUID.randomUUID().toString())
            .setSourceRevision(1)
            .setNotBefore(timestamp(clock.instant()))
            .setExpiresAt(timestamp(expiry))
            .setPolicyRevision(policy.current().longValue())
            .setConnectionEpoch(systemAgent ? 1 : 0)
            .build();
    store.insert(
        "shared_message_context",
        r.getOperationId(),
        Json.object(
            "binding",
            bindingJson(binding),
            "realm",
            context.getRealm(),
            "node",
            context.getNode(),
            "nativeKey",
            nativeKey,
            "sessionKey",
            sessionKey,
            "revoked",
            false,
            "wire",
            Base64.getEncoder().encodeToString(context.toByteArray())),
        expiry);
    return context;
  }

  private static String timestamp(Instant value) {
    return value.truncatedTo(ChronoUnit.SECONDS).toString();
  }

  SharedMessageContext read(ReadSharedMessageContextRequest r) {
    requireInstallation();
    ObjectNode saved;
    if (!r.getContextId().isEmpty() && r.getRealm().isEmpty() && r.getNode().isEmpty()) {
      uuid(r.getContextId());
      saved = store.tx(() -> store.get("shared_message_context", r.getContextId(), false));
    } else {
      if (!r.getContextId().isEmpty()
          || !IamNetworkAuthority.validNumber(r.getRealm(), false)
          || !IamNetworkAuthority.validNumber(r.getNode(), false)) denied();
      saved =
          store.tx(
              () -> {
                var rows =
                    store
                        .networkJdbc()
                        .query(
                            """
            SELECT data::text FROM iam.shared_message_context WHERE tenant_id=? AND realm=?::numeric AND node=?::numeric
            """,
                            (rs, i) -> Json.read(rs.getString(1)),
                            TenantContext.require(),
                            r.getRealm(),
                            r.getNode());
                return rows.isEmpty() ? null : rows.getFirst();
              });
    }
    if (saved == null || saved.path("revoked").asBoolean()) denied();
    var context = decode(saved);
    if (!context.getBinding().getTenantId().equals(TenantContext.require().toString())
        || !Instant.parse(context.getExpiresAt()).isAfter(clock.instant())) denied();
    // A finished individual call does not revoke this native session's durable mailbox.
    try {
      tasks.messageBinding(context.getBinding(), "message.receive");
    } catch (AurigaException failure) {
      tasks.messageBinding(context.getBinding(), "message.send");
    }
    return context.toBuilder().setPolicyRevision(store.tx(policy::current).longValue()).build();
  }

  CheckSharedMessageNodesResponse check(CheckSharedMessageNodesRequest r) {
    var check = r.getCheck();
    var limits = network.effectiveLimits();
    boolean allowed = permits(check, limits);
    var response = CheckSharedMessageNodesResponse.newBuilder().setAllowed(allowed);
    limits.forEach((key, value) -> response.putLimits(key.name(), value));
    return response.build();
  }

  // A retired address remains in the shared authority, so a revoked or missing
  // shared session cannot be retried as a device credential.
  boolean registered(String realm, String node) {
    if (!installation.test(TenantContext.require())
        || !IamNetworkAuthority.validNumber(realm, false)
        || !IamNetworkAuthority.validNumber(node, false)) return false;
    return store.tx(
        () ->
            !store
                .networkJdbc()
                .queryForList(
                    "SELECT id FROM iam.shared_message_context WHERE tenant_id=? AND realm=?::numeric AND node=?::numeric",
                    TenantContext.require(),
                    realm,
                    node)
                .isEmpty());
  }

  private void requireInstallation() {
    UUID tenant = TenantContext.require();
    if (TenantContext.PLATFORM_TENANT.equals(tenant) || !installation.test(tenant)) denied();
  }

  SharedMessageContext requireAddress(String realm, String node, String scope) {
    var context =
        read(ReadSharedMessageContextRequest.newBuilder().setRealm(realm).setNode(node).build());
    tasks.messageBinding(context.getBinding(), scope);
    return context;
  }

  SharedMessageContext requireConnection(NetworkAuthorityConnection connection) {
    if (!TenantContext.require().toString().equals(connection.getTenantId())
        || connection.getSharedContextId().isEmpty()
        || !connection.getIngress().isEmpty()
        || !connection.getServerId().isEmpty()
        || !connection.getClientId().isEmpty()
        || !connection.getClientAccount().isEmpty()
        || !connection.getUnknownFields().asMap().isEmpty()) denied();
    var context = requireAddress(connection.getRealm(), connection.getNode(), "message.receive");
    if (!context.getContextId().equals(connection.getSharedContextId())) denied();
    return context;
  }

  boolean active(String realm, String node) {
    try {
      read(ReadSharedMessageContextRequest.newBuilder().setRealm(realm).setNode(node).build());
      return true;
    } catch (AurigaException failure) {
      return rejected(failure);
    }
  }

  boolean permits(
      CheckNetworkRequest check, Map<auriga.iam.api.NetworkAuthority.Limit, Long> limits) {
    var operation = check.getOperation();
    if (!store.tx(() -> network.sharedMessagePolicy(check, limits))) return false;
    var realm = check.getRealm();
    var source = check.getSourceNode();
    var target = check.getTargetNode();
    boolean fromShared = registered(realm, source);
    boolean connect = operation == NetworkAuthorityOperation.NETWORK_AUTHORITY_OPERATION_CONNECT;
    boolean selfReceive =
        source.equals(target)
            && operation == NetworkAuthorityOperation.NETWORK_AUTHORITY_OPERATION_RECEIVE;
    boolean toShared = !connect && registered(realm, target);
    boolean sessionLocal = "1".equals(check.getLocal());
    boolean nodeControl = "0".equals(check.getLocal()) && (connect || selfReceive);
    if ((!fromShared && !toShared) || (fromShared && !sessionLocal && !nodeControl)) return false;
    try {
      String scope = connect || selfReceive ? "message.receive" : "message.send";
      if (fromShared) {
        var from = requireAddress(realm, source, scope);
        if (!connect && !toShared && !dedicated(from)) return false;
      } else if (!network.active(realm, source)) return false;
      if (!connect) {
        if (toShared) {
          var to = requireAddress(realm, target, "message.receive");
          if (!fromShared && !dedicated(to)) return false;
        } else if (!network.active(realm, target)) return false;
      }
      return store.tx(() -> network.sharedMessagePolicy(check, network.deliveryLimits()));
    } catch (AurigaException failure) {
      return rejected(failure);
    }
  }

  private static boolean dedicated(SharedMessageContext context) {
    return context.getBinding().getMode() == DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED;
  }

  private static boolean rejected(AurigaException failure) {
    if (!Set.of("common.forbidden", "common.not_found", "common.unauthenticated")
        .contains(failure.errorCode().code())) throw failure;
    return false;
  }

  private SharedMessageContext decode(ObjectNode value) {
    try {
      return SharedMessageContext.parseFrom(
          Base64.getDecoder().decode(value.path("wire").asString()));
    } catch (Exception failure) {
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  private static String nativeKey(OpenSharedMessageContextRequest r) {
    var value =
        Json.object(
            "binding",
            bindingJson(r.getCapability().getBinding()),
            "node",
            r.getAuthenticatedNodeId(),
            "boot",
            r.getBootId(),
            "native",
            r.getNativeBindingId(),
            "revision",
            r.getNativeBindingRevision());
    return Secrets.hash(value.toString());
  }

  private static void denied() {
    throw new AurigaException(CommonErrors.FORBIDDEN);
  }
}
