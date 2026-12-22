package auriga.iam;

import auriga.common.audit.AuditEntry;
import auriga.common.audit.AuditLogger;
import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.security.AuthorizationRules;
import auriga.contracts.iam.v1.NetworkAuthorityConnection;
import auriga.contracts.iam.v1.NetworkConnectionAnchor;
import auriga.contracts.iam.v1.ReadNetworkConnectionAnchorRequest;
import auriga.contracts.iam.v1.ReadNetworkConnectionAnchorResponse;
import auriga.iam.api.NetworkAuthority;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.time.Clock;
import java.time.Instant;
import java.util.*;
import java.util.function.Supplier;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.node.ObjectNode;

/** Persistent N1 authority. No process-local authorization cache and no model session tree. */
public final class IamNetworkAuthority implements NetworkAuthority {
  private static final BigInteger MAX = new BigInteger("18446744073709551615");
  private final IamStore store;
  private final JdbcTemplate jdbc;
  private final IamNetworkPolicyRevision policyRevision;
  private final IamNetworkConnectionAnchors connectionAnchors;
  private final DeviceAccessAuthority devices;
  private final AuditLogger audit;
  private final Clock clock;
  private final Set<String> servers;

  public IamNetworkAuthority(
      IamStore store,
      DeviceAccessAuthority devices,
      AuditLogger audit,
      Clock clock,
      Set<String> servers) {
    this.store = store;
    this.jdbc = store.networkJdbc();
    this.policyRevision = new IamNetworkPolicyRevision(store);
    this.connectionAnchors = new IamNetworkConnectionAnchors(store);
    this.devices = devices;
    this.audit = audit;
    this.clock = clock;
    this.servers = Set.copyOf(servers);
  }

  @Override
  public Node register(String accessToken) {
    return registerWithOutcome(accessToken).identity();
  }

  @Override
  public RegistrationOutcome registerWithOutcome(String accessToken) {
    return registerDevice(accessToken, null, null);
  }

  @Override
  public RegistrationOutcome registerInstallation(String token, String key, String signature) {
    if (key == null || signature == null) return denied();
    return registerDevice(token, key, signature);
  }

  private RegistrationOutcome registerDevice(String accessToken, String key, String signature) {
    store.requireTransactionReleased();
    if (TenantContext.PLATFORM_TENANT.equals(TenantContext.require())) return denied();
    var identity = require(devices.access(accessToken));
    if (key != null) NetworkInstallationProof.verify(identity, key, signature);
    // No device/session locks may survive into the independent reservation transaction.
    String reserved =
        store.isolated(
            TenantContext.require(),
            () -> {
              store.lock("network-authority");
              enabled();
              require(devices.credential(identity.tenant(), identity.account(), identity.device()));
              Node existing = nodeByDevice(identity.device());
              if (existing != null) return existing.node();
              // Never reserve an existing installation's number for a later INSERT.
              if (key != null && installationNode(identity, key) != null) return null;
              ensureRealm(jdbc);
              var values =
                  jdbc.query(
                      """
                      UPDATE iam.network_realm SET next_node=next_node+1
                      WHERE tenant_id=? AND next_node<=18446744073709551615
                      RETURNING (next_node-1)::text
                      """,
                      (rs, i) -> rs.getString(1),
                      TenantContext.require());
              if (values.isEmpty()) throw new AurigaException(CommonErrors.UNAVAILABLE);
              return values.getFirst();
            });
    return transaction(
        () -> {
          require(devices.credential(identity.tenant(), identity.account(), identity.device()));
          enabled();
          if (key != null) {
            var device = store.get("device", identity.device(), false);
            if (!DeviceAccessAuthority.memberDevice(device)
                || !"dsh_connect".equals(device.path("kind").asString())) return denied();
            String bound = installationNode(identity, key);
            if (bound != null) {
              Node previous = node(bound);
              if (previous == null
                  || previous.revoked()
                  || !identity.account().equals(previous.account())) return denied();
              if (!previous.device().equals(identity.device())) {
                if (nodeByDevice(identity.device()) != null) return denied();
                var tenant = TenantContext.require();
                var current = UUID.fromString(identity.device());
                int changed =
                    jdbc.update(
                        """
                    UPDATE iam.network_node SET device_id=? WHERE tenant_id=? AND node=? AND NOT revoked
                    AND NOT EXISTS (SELECT 1 FROM iam.network_previous_device WHERE tenant_id=? AND device_id=?)
                    """,
                        current,
                        tenant,
                        number(bound),
                        tenant,
                        current);
                if (changed != 1) return denied();
                jdbc.update(
                    "INSERT INTO iam.network_previous_device(tenant_id,device_id,node) VALUES(?,?,?)",
                    tenant,
                    UUID.fromString(previous.device()),
                    number(bound));
                policyRevision.bump();
                record(
                    "rebind",
                    bound,
                    Map.of("previousDevice", previous.device(), "device", identity.device()));
              }
              record("register", bound, Map.of("device", identity.device()));
              return new RegistrationOutcome(nodeByDevice(identity.device()), false);
            }
          }
          if (reserved == null) return denied();
          int inserted =
              jdbc.update(
                  """
              INSERT INTO iam.network_node(tenant_id,node,account_id,device_id)
              SELECT ?,?,?,? WHERE NOT EXISTS (
                SELECT 1 FROM iam.network_previous_device WHERE tenant_id=? AND device_id=?)
              ON CONFLICT (tenant_id,device_id) DO NOTHING
              """,
                  TenantContext.require(),
                  number(reserved),
                  UUID.fromString(identity.account()),
                  UUID.fromString(identity.device()),
                  TenantContext.require(),
                  UUID.fromString(identity.device()));
          Node node = nodeByDevice(identity.device());
          if (node == null || node.revoked() || !node.account().equals(identity.account())) deny();
          if (key != null
              && jdbc.update(
                      "UPDATE iam.network_node SET installation_key=? WHERE tenant_id=? AND node=? AND installation_key IS NULL",
                      key,
                      TenantContext.require(),
                      number(node.node()))
                  != 1) return denied();
          if (inserted == 1) policyRevision.bump();
          record("register", node.node(), Map.of("device", node.device()));
          // Returned to the caller only after TransactionTemplate has committed.
          return new RegistrationOutcome(node, inserted == 1);
        });
  }

  @Override
  public Ticket prepare(String accessToken, String nodeId, String audience) {
    store.requireTransactionReleased();
    if (TenantContext.PLATFORM_TENANT.equals(TenantContext.require())) return denied();
    var identity = require(devices.access(accessToken));
    if (!validNumber(nodeId, false) || audience == null || !servers.contains(audience))
      return denied();
    return transaction(
        () -> {
          enabled();
          Node node = node(nodeId);
          if (node == null
              || node.revoked()
              || !node.device().equals(identity.device())
              || !node.account().equals(identity.account())) return denied();
          var current =
              require(devices.credential(identity.tenant(), node.account(), node.device()));
          Instant expiry =
              min(clock.instant().plusSeconds(30), min(identity.expiresAt(), current.expiresAt()));
          Instant connectionExpiry =
              min(
                  current.expiresAt(),
                  clock.instant().plusSeconds(limits().get(Limit.CONNECTION_SECONDS)));
          if (!clock.instant().isBefore(expiry)) return denied();
          // Bound outstanding tickets per device, without collecting or scanning other nodes.
          jdbc.update(
              "DELETE FROM iam.network_ticket WHERE tenant_id=? AND data->>'node'=? AND"
                  + " expires_at<=?",
              TenantContext.require(),
              nodeId,
              java.sql.Timestamp.from(clock.instant()));
          Long outstanding =
              jdbc.queryForObject(
                  """
                  SELECT count(*) FROM iam.network_ticket WHERE tenant_id=? AND data->>'node'=?
                  """,
                  Long.class,
                  TenantContext.require(),
                  nodeId);
          if (outstanding == null || outstanding >= 8) return denied();
          String raw = Secrets.random();
          store.insert(
              "network_ticket",
              Secrets.hash(raw),
              Json.object(
                  "node",
                  nodeId,
                  "device",
                  node.device(),
                  "account",
                  node.account(),
                  "realm",
                  node.realm(),
                  "audience",
                  audience,
                  "connectionExpiresAt",
                  connectionExpiry.toString(),
                  "expiresAt",
                  expiry.toString()),
              expiry);
          return new Ticket(raw, node, audience, expiry, connectionExpiry);
        });
  }

  /**
   * Read-only cloud DSH 1+N configuration scope (ADR 0026). Does not allocate a node, mutate
   * database tables, bump policyRevision, or emit registration audit logs.
   */
  DeviceNetworkScope cloudConfigurationScope(String cloudDeviceId) {
    store.requireTransactionReleased();
    if (TenantContext.PLATFORM_TENANT.equals(TenantContext.require())) return denied();
    if (!validUuid(cloudDeviceId)) return denied();
    return store.tx(
        () -> {
          enabled();
          var realms =
              jdbc.queryForList(
                  "SELECT realm::text FROM iam.network_realm WHERE tenant_id=?",
                  String.class,
                  TenantContext.require());
          if (realms.isEmpty()) throw new AurigaException(CommonErrors.NOT_FOUND);
          return new DeviceNetworkScope(
              TenantContext.require().toString(), cloudDeviceId, realms.getFirst());
        });
  }

  /**
   * Controlled cloud DSH 1+N node registration (ADR 0026). Called only after Edge + IAM
   * CloudDshAuthorization verified the active browser session and grant revision.
   */
  RegistrationOutcome registerCloudNode(
      String accountId, String cloudDeviceId, Instant sessionExpiry) {
    store.requireTransactionReleased();
    if (TenantContext.PLATFORM_TENANT.equals(TenantContext.require())) return denied();
    if (!validUuid(accountId)
        || !validUuid(cloudDeviceId)
        || sessionExpiry == null
        || !clock.instant().isBefore(sessionExpiry)) return denied();
    limitCloud(accountId, cloudDeviceId);
    String reserved =
        store.isolated(
            TenantContext.require(),
            () -> {
              store.lock("network-authority");
              enabled();
              Node existing = nodeByDevice(cloudDeviceId);
              if (existing != null) return existing.node();
              ensureRealm(jdbc);
              var values =
                  jdbc.query(
                      """
                      UPDATE iam.network_realm SET next_node=next_node+1
                      WHERE tenant_id=? AND next_node<=18446744073709551615
                      RETURNING (next_node-1)::text
                      """,
                      (rs, i) -> rs.getString(1),
                      TenantContext.require());
              if (values.isEmpty()) throw new AurigaException(CommonErrors.UNAVAILABLE);
              return values.getFirst();
            });
    return transaction(
        () -> {
          enabled();
          ensureCloudBackingDevice(accountId, cloudDeviceId, sessionExpiry);
          int inserted =
              jdbc.update(
                  """
              INSERT INTO iam.network_node(tenant_id,node,account_id,device_id)
              SELECT ?,?,?,? WHERE NOT EXISTS (
                SELECT 1 FROM iam.network_previous_device WHERE tenant_id=? AND device_id=?)
              ON CONFLICT (tenant_id,device_id) DO NOTHING
              """,
                  TenantContext.require(),
                  number(reserved),
                  UUID.fromString(accountId),
                  UUID.fromString(cloudDeviceId),
                  TenantContext.require(),
                  UUID.fromString(cloudDeviceId));
          Node node = nodeByDevice(cloudDeviceId);
          if (node == null || node.revoked()) return denied();
          if (!node.account().equals(accountId)) {
            int updated =
                jdbc.update(
                    "UPDATE iam.network_node SET account_id=? WHERE tenant_id=? AND device_id=? AND NOT revoked",
                    UUID.fromString(accountId),
                    TenantContext.require(),
                    UUID.fromString(cloudDeviceId));
            if (updated != 1) return denied();
            policyRevision.bump();
            node = nodeByDevice(cloudDeviceId);
            if (node == null || node.revoked() || !node.account().equals(accountId))
              return denied();
          }
          if (inserted == 1) policyRevision.bump();
          // Edge delegates the operation. Keep its identity as the system actor.
          IamAudit.record(
              audit,
              AuditEntry.builder("iam.network.register")
                  .target("node", node.node())
                  .detail("device", node.device())
                  .detail("cloud", true)
                  .build());
          return new RegistrationOutcome(node, inserted == 1);
        });
  }

  /**
   * Controlled cloud DSH 1+N ticket issuance (ADR 0026). Reuses the standard ticket store and
   * per-node outstanding ticket bound so ai-gateway redeem and collab delivery work natively.
   */
  Ticket prepareCloudTicket(
      String accountId,
      String cloudDeviceId,
      String nodeId,
      String audience,
      Instant sessionExpiry) {
    store.requireTransactionReleased();
    if (TenantContext.PLATFORM_TENANT.equals(TenantContext.require())) return denied();
    if (!validUuid(accountId)
        || !validUuid(cloudDeviceId)
        || !validNumber(nodeId, false)
        || audience == null
        || !servers.contains(audience)
        || sessionExpiry == null
        || !clock.instant().isBefore(sessionExpiry)) return denied();
    limitCloud(accountId, cloudDeviceId);
    return transaction(
        () -> {
          enabled();
          ensureCloudBackingDevice(accountId, cloudDeviceId, sessionExpiry);
          Node node = node(nodeId);
          if (node == null || node.revoked() || !node.device().equals(cloudDeviceId))
            return denied();
          if (!node.account().equals(accountId)) {
            int updated =
                jdbc.update(
                    "UPDATE iam.network_node SET account_id=? WHERE tenant_id=? AND device_id=? AND NOT revoked",
                    UUID.fromString(accountId),
                    TenantContext.require(),
                    UUID.fromString(cloudDeviceId));
            if (updated != 1) return denied();
            policyRevision.bump();
            node = node(nodeId);
            if (node == null || node.revoked() || !node.account().equals(accountId))
              return denied();
          }
          var current =
              require(
                  devices.credential(
                      TenantContext.require().toString(), node.account(), node.device()));
          Instant expiry =
              min(clock.instant().plusSeconds(30), min(sessionExpiry, current.expiresAt()));
          Instant connectionExpiry =
              min(
                  current.expiresAt(),
                  clock.instant().plusSeconds(limits().get(Limit.CONNECTION_SECONDS)));
          if (!clock.instant().isBefore(expiry)) return denied();
          jdbc.update(
              "DELETE FROM iam.network_ticket WHERE tenant_id=? AND data->>'node'=? AND"
                  + " expires_at<=?",
              TenantContext.require(),
              nodeId,
              java.sql.Timestamp.from(clock.instant()));
          Long outstanding =
              jdbc.queryForObject(
                  """
                  SELECT count(*) FROM iam.network_ticket WHERE tenant_id=? AND data->>'node'=?
                  """,
                  Long.class,
                  TenantContext.require(),
                  nodeId);
          if (outstanding == null || outstanding >= 8) return denied();
          String raw = Secrets.random();
          store.insert(
              "network_ticket",
              Secrets.hash(raw),
              Json.object(
                  "node",
                  nodeId,
                  "device",
                  node.device(),
                  "account",
                  node.account(),
                  "realm",
                  node.realm(),
                  "audience",
                  audience,
                  "connectionExpiresAt",
                  connectionExpiry.toString(),
                  "expiresAt",
                  expiry.toString()),
              expiry);
          return new Ticket(raw, node, audience, expiry, connectionExpiry);
        });
  }

  /**
   * Issues a short-lived (<=60s) device access JWT strictly scoped to auriga.connect so Edge can
   * authenticate POST /api/ai/v1/network/submit to ai-gateway for this verified cloud node.
   */
  TokenService.IssuedToken issueCloudSubmitToken(
      String accountId, String cloudDeviceId, Instant sessionExpiry, TokenService tokens) {
    store.requireTransactionReleased();
    if (tokens == null
        || TenantContext.PLATFORM_TENANT.equals(TenantContext.require())
        || !validUuid(accountId)
        || !validUuid(cloudDeviceId)
        || sessionExpiry == null
        || !clock.instant().isBefore(sessionExpiry)) return denied();
    limitCloudSubmit(accountId, cloudDeviceId);
    return TokenService.withSigningKey(
        tokens,
        () ->
            transaction(
                () -> {
                  enabled();
                  ObjectNode account = store.get("account", accountId, false);
                  if (account == null || !"active".equals(account.path("status").asString()))
                    return denied();
                  String memberType = account.path("memberType").asString("member");
                  Node node = nodeByDevice(cloudDeviceId);
                  if (node == null || node.revoked() || !node.account().equals(accountId))
                    return denied();
                  var current =
                      require(
                          devices.credential(
                              TenantContext.require().toString(), node.account(), node.device()));
                  Instant notAfter =
                      min(clock.instant().plusSeconds(60), min(sessionExpiry, current.expiresAt()));
                  if (!clock.instant().isBefore(notAfter)) return denied();
                  return tokens.issueAccess(
                      TenantContext.require(),
                      accountId,
                      "auriga",
                      "device",
                      "device",
                      null,
                      UUID.fromString(cloudDeviceId),
                      clock.instant(),
                      null,
                      "auriga.connect",
                      memberType,
                      null,
                      notAfter);
                }));
  }

  private void limitCloud(String accountId, String cloudDeviceId) {
    store.requireTransactionReleased();
    var now = clock.instant();
    store.limit("network-client:tenant", now, 3000);
    store.limit("network-client:account:" + accountId, now, 120);
    store.limit("network-client:device:" + cloudDeviceId, now, 30);
  }

  private void limitCloudSubmit(String accountId, String cloudDeviceId) {
    store.requireTransactionReleased();
    var now = clock.instant();
    store.limit("network-submit:tenant", now, 30000);
    store.limit("network-submit:account:" + accountId, now, 1200);
    store.limit("network-submit:device:" + cloudDeviceId, now, 300);
  }

  private void ensureCloudBackingDevice(
      String accountId, String cloudDeviceId, Instant sessionExpiry) {
    ensureCloudBackingDevice(accountId, cloudDeviceId, sessionExpiry, "cloud_dsh");
  }

  // Called under the live browser session transaction. A model-only device
  // never registers a network node or depends on the message realm.
  void ensureCloudModelDevice(String accountId, String device, Instant expiry) {
    store.lock("cloud-model:" + device);
    ensureCloudBackingDevice(accountId, device, expiry, "cloud_model");
  }

  private void ensureCloudBackingDevice(
      String accountId, String cloudDeviceId, Instant sessionExpiry, String kind) {
    ObjectNode account = store.get("account", accountId, false);
    if (account == null || !"active".equals(account.path("status").asString())) deny();
    Instant now = clock.instant();
    Instant maxExpiry = now.plusSeconds(86400);
    Instant targetExpiry = min(sessionExpiry, maxExpiry);
    if (!now.isBefore(targetExpiry)) deny();
    String tenant = TenantContext.require().toString();
    // Follow the system-wide lock order (session first, device second) to prevent AB-BA deadlocks
    // with DeviceAccessAuthority.credential / resolveConnection.
    ObjectNode initialDevice = store.get("device", cloudDeviceId, false);
    if (initialDevice != null) {
      String initialSid = initialDevice.path("sessionId").asString();
      ObjectNode existingSession =
          initialSid.isEmpty() ? null : store.byId("session", initialSid, true);
      ObjectNode existingDevice = store.get("device", cloudDeviceId, true);
      if (existingDevice == null
          || !kind.equals(existingDevice.path("kind").asString())
          || ("cloud_model".equals(kind)
              && !accountId.equals(existingDevice.path("accountId").asString()))
          || existingDevice.path("revoked").asBoolean()) deny();
      if (!initialSid.equals(existingDevice.path("sessionId").asString()))
        throw new AurigaException(CommonErrors.UNAVAILABLE);
      String sid = initialSid;
      boolean rotateSession =
          existingSession == null
              || existingSession.path("revoked").asBoolean()
              || !"cloud_dsh".equals(existingSession.path("kind").asString())
              || !accountId.equals(existingSession.path("accountId").asString());
      if (rotateSession) {
        if (existingSession != null && !existingSession.path("revoked").asBoolean()) {
          existingSession.put("revoked", true);
          store.save("session", existingSession);
        }
        sid = createCloudBackingSession(tenant, accountId, targetExpiry);
      } else {
        existingSession.put("expiresAt", targetExpiry.toString());
        existingSession.put("idleExpiresAt", targetExpiry.toString());
        store.save("session", existingSession);
        jdbc.update(
            "UPDATE iam.session SET expires_at=? WHERE tenant_id=? AND id=?::uuid",
            java.sql.Timestamp.from(targetExpiry),
            TenantContext.require(),
            sid);
      }
      existingDevice.put("accountId", accountId);
      existingDevice.put("sessionId", sid);
      existingDevice.put("scope", "auriga.connect");
      existingDevice.put("revoked", false);
      store.save("device", existingDevice);
      return;
    }
    String sid = createCloudBackingSession(tenant, accountId, targetExpiry);
    store.insert(
        "device",
        cloudDeviceId,
        Json.object(
            "accountId",
            accountId,
            "sessionId",
            sid,
            "scope",
            "auriga.connect",
            "kind",
            kind,
            "authorizationMode",
            kind,
            "revoked",
            false),
        null);
  }

  private String createCloudBackingSession(String tenant, String accountId, Instant expiry) {
    String sid = auriga.common.persistence.UuidV7.next().toString();
    store.insert(
        "session",
        sid,
        Json.object(
            "sessionId",
            sid,
            "tenantId",
            tenant,
            "accountId",
            accountId,
            "audience",
            "portal",
            "kind",
            "cloud_dsh",
            "revoked",
            false,
            "expiresAt",
            expiry.toString(),
            "idleExpiresAt",
            expiry.toString()),
        expiry);
    return sid;
  }

  private static boolean validUuid(String value) {
    if (value == null) return false;
    try {
      return UUID.fromString(value).toString().equals(value);
    } catch (IllegalArgumentException invalid) {
      return false;
    }
  }

  @Override
  public Connection redeem(
      String raw, String nodeId, String device, String audience, IngressBinding binding) {
    caller("svc:ai-gateway");
    if (raw == null || !raw.matches("[A-Za-z0-9_-]{43}")) return denied();
    // Commit consumption before calling credential(), whose participating transaction
    // can become rollback-only even when its exception is caught by the caller.
    ObjectNode ticket =
        transaction(
            () -> {
              String hash = Secrets.hash(raw);
              ObjectNode found = store.get("network_ticket", hash, true);
              if (found != null) store.delete("network_ticket", hash);
              return found;
            });
    if (ticket == null) return denied();
    store.requireTransactionReleased();
    if (!online(store.tx(() -> node(nodeId)))) return denied();
    Connection result =
        transaction(
            () -> {
              enabled();
              if (!validNumber(nodeId, false)
                  || audience == null
                  || !servers.contains(audience)
                  || !ticket.path("node").asString().equals(nodeId)
                  || !ticket.path("device").asString().equals(device)
                  || !ticket.path("audience").asString().equals(audience)
                  || !clock.instant().isBefore(Instant.parse(ticket.path("expiresAt").asString())))
                return null;
              Node node = node(nodeId);
              if (node == null
                  || node.revoked()
                  || !node.device().equals(device)
                  || !node.account().equals(ticket.path("account").asString())
                  || !node.realm().equals(ticket.path("realm").asString())) return null;
              var credential =
                  devices.credential(TenantContext.require().toString(), node.account(), device);
              if (credential == null
                  || !TenantContext.require().toString().equals(credential.tenant())
                  || !node.account().equals(credential.account())
                  || !node.device().equals(credential.device())
                  || !clock.instant().isBefore(credential.expiresAt())) return null;
              Instant expiry =
                  min(
                      min(
                          credential.expiresAt(),
                          Instant.parse(ticket.path("connectionExpiresAt").asString())),
                      clock
                          .instant()
                          .plusSeconds(Math.min(3600, limits().get(Limit.CONNECTION_SECONDS))));
              if (!clock.instant().isBefore(expiry)) return null;
              if (binding == null
                  || !Objects.toString(binding.serverId(), "").matches("N[A-Z2-7]{55}")
                  || !validNumber(binding.clientId(), false)
                  || !Objects.toString(binding.userNkey(), "").matches("U[A-Z2-7]{55}")
                  || !ingressForTicket(raw).equals(binding.ingress())
                  || binding.account() == null
                  || binding.account().isBlank()
                  || binding.account().length() > 256) return null;
              // Reclaim only expired bindings for this node; other live ingresses remain
              // distinct until READY fences the prior epoch in collab.
              jdbc.update(
                  "DELETE FROM iam.network_ingress WHERE tenant_id=? AND data->>'realm'=? AND data->>'node'=? AND expires_at<=?",
                  TenantContext.require(),
                  node.realm(),
                  nodeId,
                  java.sql.Timestamp.from(clock.instant()));
              // credential() already holds session/device locks in this transaction. Persist the
              // real redeem backing-session; delivery must never attach old ingress to a new login.
              ObjectNode backingDevice = store.get("device", device, false);
              String backingSession =
                  backingDevice == null ? "" : backingDevice.path("sessionId").asString();
              ObjectNode ingress =
                  store.insert(
                      "network_ingress",
                      binding.ingress(),
                      Json.object(
                          "realm",
                          node.realm(),
                          "node",
                          node.node(),
                          "device",
                          device,
                          "sessionId",
                          backingSession,
                          "serverId",
                          binding.serverId(),
                          "clientId",
                          binding.clientId(),
                          "userNkey",
                          binding.userNkey(),
                          "account",
                          binding.account(),
                          "audience",
                          audience,
                          "expiresAt",
                          expiry.toString()),
                      expiry);
              connectionAnchors.retain(
                  connection(
                      new TargetBinding(
                          node.realm(),
                          node.node(),
                          binding.ingress(),
                          binding.serverId(),
                          binding.clientId(),
                          binding.account())),
                  UUID.fromString(ingress.path("id").asString()),
                  UUID.fromString(node.account()),
                  UUID.fromString(node.device()),
                  UUID.fromString(backingSession),
                  clock.instant());
              jdbc.update(
                  "INSERT INTO iam.network_ingress_tenant(tenant_id) VALUES (?) ON CONFLICT DO NOTHING",
                  TenantContext.require());
              return new Connection(node, audience, expiry);
            });
    return result == null ? denied() : result;
  }

  @Override
  public boolean active(String realm, String nodeId) {
    caller("svc:ai-gateway", "svc:collab");
    if (!validNumber(realm, false) || !validNumber(nodeId, false)) return false;
    store.requireTransactionReleased();
    if (!online(store.tx(() -> node(nodeId)))) return false;
    return transaction(() -> config().path("enabled").asBoolean(true) && live(node(nodeId), realm));
  }

  static String ingressForTicket(String raw) {
    byte[] bytes = HexFormat.of().parseHex(Secrets.hash(raw).substring(0, 32));
    String alphabet = "abcdefghijklmnopqrstuvwxyz234567";
    var result = new StringBuilder(26);
    int buffer = 0, bits = 0;
    for (byte value : bytes) {
      buffer = (buffer << 8) | (value & 255);
      bits += 8;
      while (bits >= 5) {
        bits -= 5;
        result.append(alphabet.charAt((buffer >>> bits) & 31));
      }
    }
    if (bits > 0) result.append(alphabet.charAt((buffer << (5 - bits)) & 31));
    return result.toString();
  }

  @Override
  public Map<NodeReference, Boolean> activeBatch(List<NodeReference> requested) {
    caller("svc:ai-gateway");
    if (requested == null || requested.size() > 10000)
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    var result = new LinkedHashMap<NodeReference, Boolean>();
    for (var key : requested) {
      if (key == null || !validNumber(key.realm(), false) || !validNumber(key.node(), false))
        throw new AurigaException(CommonErrors.VALIDATION_FAILED);
      result.put(key, false);
    }
    if (result.isEmpty()) return result;
    // The join already checks the ordinary desktop's live node, device, session and account.
    // Never carry its result across calls. Other identities still need the online check after
    // releasing the transaction (including any identities supplied outside the device join).
    var verifiedInBatch = new HashSet<NodeReference>();
    record BatchDevice(NodeReference key, boolean standard) {}
    var checked =
        store.tx(
            () -> {
              long timeoutMillis = 2000;
              var deadline = io.grpc.Context.current().getDeadline();
              if (deadline != null)
                timeoutMillis =
                    Math.min(
                        timeoutMillis,
                        deadline.timeRemaining(java.util.concurrent.TimeUnit.MILLISECONDS));
              if (timeoutMillis <= 0 || io.grpc.Context.current().isCancelled())
                throw new AurigaException(CommonErrors.UNAVAILABLE);
              jdbc.execute("SET LOCAL statement_timeout='" + timeoutMillis + "ms'");
              if (!config().path("enabled").asBoolean(true)) return result;
              var ids = result.keySet().stream().map(NodeReference::node).distinct().toList();
              var args = new ArrayList<Object>();
              args.add(TenantContext.require());
              args.add(java.sql.Timestamp.from(clock.instant()));
              args.add(java.sql.Timestamp.from(clock.instant()));
              for (var id : ids) args.add(number(id));
              String sql =
                  """
          SELECT r.realm::text,n.node::text,d.data->>'authorizationMode'
          FROM iam.network_node n
          JOIN iam.network_realm r USING(tenant_id)
          JOIN iam.device d ON d.tenant_id=n.tenant_id AND d.id=n.device_id AND d.lookup_key=n.device_id::text
          JOIN iam.session s ON s.tenant_id=n.tenant_id AND s.id=(d.data->>'sessionId')::uuid
          JOIN iam.account a ON a.tenant_id=n.tenant_id AND a.id=n.account_id
          WHERE n.tenant_id=? AND NOT n.revoked
            AND d.data->>'accountId'=n.account_id::text
            AND d.data->>'deviceType' IS DISTINCT FROM 'managed'
            AND d.data->'managedInstance' IS NULL AND d.data->'managedVersion' IS NULL
            AND s.data->>'kind' IS DISTINCT FROM 'managed_device'
            AND s.data->'managedInstance' IS NULL AND s.data->'managedVersion' IS NULL
            AND NOT COALESCE((d.data->>'revoked')::boolean,false)
            AND d.data->>'scope' ~ '(^| )auriga[.]connect( |$)'
            AND s.data->>'tenantId'=n.tenant_id::text
            AND s.data->>'accountId'=n.account_id::text
            AND s.data->>'audience'='portal'
            AND NOT COALESCE((s.data->>'revoked')::boolean,false)
            AND (s.data->>'expiresAt')::timestamptz>?
            AND (s.data->>'idleExpiresAt')::timestamptz>?
            AND a.data->>'status'='active' AND n.node IN (
          """
                      + String.join(",", Collections.nCopies(ids.size(), "?"))
                      + ")";
              for (var candidate :
                  jdbc.query(
                      sql,
                      (rs, i) ->
                          new BatchDevice(
                              new NodeReference(rs.getString(1), rs.getString(2)),
                              StandardDevices.MODE.equals(rs.getString(3))),
                      args.toArray())) {
                if (!result.containsKey(candidate.key())) continue;
                result.put(candidate.key(), true);
                if (!candidate.standard()) verifiedInBatch.add(candidate.key());
              }
              return result;
            });
    store.requireTransactionReleased();
    for (var entry : checked.entrySet()) {
      if (entry.getValue()
          && !verifiedInBatch.contains(entry.getKey())
          && !online(store.tx(() -> node(entry.getKey().node())))) entry.setValue(false);
    }
    return checked;
  }

  @Override
  public Decision check(Check request) {
    caller("svc:ai-gateway", "svc:collab");
    store.requireTransactionReleased();
    boolean authorized =
        request != null
            && online(store.tx(() -> node(request.sourceNode())))
            && (request.operation() == Operation.CONNECT
                || online(store.tx(() -> node(request.targetNode()))));
    return transaction(
        () -> {
          var limits = limits();
          boolean allowed = authorized && permitted(request, limits);
          return new Decision(allowed, allowed ? "allowed" : "network_denied", limits);
        });
  }

  /** Existing effective organization ceilings; no policy mutation or rate reservation. */
  Map<Limit, Long> effectiveLimits() {
    caller("svc:collab");
    return transaction(this::limits);
  }

  /** Package-only policy portion inside delivery's identity/policy/source transaction. */
  Map<Limit, Long> deliveryLimits() {
    return limits();
  }

  boolean permitsDelivery(Check request, boolean desktopPair) {
    return permitted(request, limits(), desktopPair);
  }

  record TargetBinding(
      String realm,
      String node,
      String ingress,
      String serverId,
      String clientId,
      String account) {}

  record TargetSnapshot(
      Node node, ObjectNode ingress, ObjectNode device, ObjectNode session, ObjectNode account) {}

  record ResolvedTarget(Instant expiresAt, NetworkConnectionAnchor anchor) {}

  ReadNetworkConnectionAnchorResponse readConnectionAnchor(
      ReadNetworkConnectionAnchorRequest request) {
    caller("svc:collab");
    return connectionAnchors.read(request);
  }

  private static NetworkAuthorityConnection connection(TargetBinding b) {
    return NetworkAuthorityConnection.newBuilder()
        .setTenantId(TenantContext.require().toString())
        .setRealm(b.realm())
        .setNode(b.node())
        .setIngress(b.ingress())
        .setServerId(b.serverId())
        .setClientId(b.clientId())
        .setClientAccount(b.account())
        .build();
  }

  /**
   * Resolve only an existing redeem generation. Native device IDs are never rebound by OAuth;
   * serverId/ingress identify the broker/redeem generation. No source/local registry is inferred.
   * Check backing authority outside the network transaction, then compare its complete persisted
   * snapshots under locks. Even an expiry extension during the call requires a fresh query.
   */
  Instant resolveTarget(TargetBinding binding) {
    var result = resolveConnection(binding);
    return result == null ? null : result.expiresAt();
  }

  ResolvedTarget resolveConnection(TargetBinding binding) {
    caller("svc:collab");
    store.requireTransactionReleased();
    if (binding == null
        || !validNumber(binding.realm(), false)
        || !validNumber(binding.node(), false)
        || binding.ingress() == null
        || !binding.ingress().matches("[a-z2-7]{26}")) return null;
    TargetSnapshot before = store.tx(() -> targetSnapshot(binding, false));
    if (before == null) return null;
    if (!online(before.node())) return null;
    // credential() reuses the canonical owner/device/backing-session checks, without idle touch.
    var credential =
        devices.credential(
            TenantContext.require().toString(), before.node().account(), before.node().device());
    if (credential == null
        || !TenantContext.require().toString().equals(credential.tenant())
        || !before.node().account().equals(credential.account())
        || !before.node().device().equals(credential.device())) return null;
    ResolvedTarget result =
        transaction(
            () -> {
              TargetSnapshot after = targetSnapshot(binding, true);
              if (!before.equals(after) || !config().path("enabled").asBoolean(true)) return null;
              Instant expiry =
                  min(
                      credential.expiresAt(),
                      Instant.parse(after.ingress().path("expiresAt").asString()));
              if (!clock.instant().isBefore(expiry)) return null;
              var anchor =
                  connectionAnchors.existing(
                      connection(binding),
                      UUID.fromString(after.ingress().path("id").asString()),
                      UUID.fromString(after.node().account()),
                      UUID.fromString(after.node().device()),
                      UUID.fromString(after.session().path("sessionId").asString()));
              return new ResolvedTarget(expiry, anchor);
            });
    // Commit and lock release consume time too; never return an already expired grant.
    return result != null && clock.instant().isBefore(result.expiresAt()) ? result : null;
  }

  private TargetSnapshot targetSnapshot(TargetBinding b, boolean lock) {
    TargetSnapshot identity = targetIdentity(b, lock);
    if (identity == null) return null;
    Node n = identity.node();
    // Fetch the complete exact ingress after identity locks; never return an earlier unlocked copy.
    ObjectNode ingress = store.get("network_ingress", b.ingress(), lock);
    if (ingress == null
        || !b.realm().equals(ingress.path("realm").asString())
        || !b.node().equals(ingress.path("node").asString())
        || !n.device().equals(ingress.path("device").asString())
        || !Objects.equals(b.serverId(), ingress.path("serverId").asString())
        || !Objects.equals(b.clientId(), ingress.path("clientId").asString())
        || !Objects.equals(b.account(), ingress.path("account").asString())
        || !ingress.path("serverId").asString().matches("N[A-Z2-7]{55}")
        || !validNumber(ingress.path("clientId").asString(), false)
        || !ingress.path("userNkey").asString().matches("U[A-Z2-7]{55}")
        || !servers.contains(ingress.path("audience").asString())
        || !clock.instant().isBefore(Instant.parse(ingress.path("expiresAt").asString())))
      return null;
    return new TargetSnapshot(
        n, ingress, identity.device(), identity.session(), identity.account());
  }

  private TargetSnapshot targetIdentity(TargetBinding b, boolean lock) {
    Node n = node(b.node());
    if (n == null || n.revoked() || !n.realm().equals(b.realm())) return null;
    // Shared identity -> ingress order also used by source transactions and device refresh.
    // Read the device without a lock only to locate the backing session, then re-read under locks.
    ObjectNode device = store.get("device", n.device(), false);
    if (device == null) return null;
    ObjectNode session = store.byId("session", device.path("sessionId").asString(), lock);
    if (lock) device = store.get("device", n.device(), true);
    ObjectNode account = store.get("account", n.account(), lock);
    if (device == null
        || session == null
        || account == null
        || !n.account().equals(device.path("accountId").asString())
        || !device.path("sessionId").asString().equals(session.path("sessionId").asString())
        || !n.account().equals(session.path("accountId").asString())) return null;
    return new TargetSnapshot(n, null, device, session, account);
  }

  record SourceSnapshot(
      TargetSnapshot target,
      UUID ingressId,
      Instant ingressExpiry,
      List<Instant> identityExpiries,
      BigInteger revision,
      ObjectNode config) {}

  record DeliverySnapshots(SourceSnapshot source, SourceSnapshot target) {}

  /** Caller holds tenant network-authority first; multiple identity rows lock by class then ID. */
  DeliverySnapshots deliverySnapshots(TargetBinding source, TargetBinding target) {
    var bindings = List.of(source, target);
    var identities = new ArrayList<TargetSnapshot>();
    var sessionIds = new TreeSet<String>();
    var deviceIds = new TreeSet<String>();
    var accountIds = new TreeSet<String>();
    for (var binding : bindings) {
      var identity = targetIdentity(binding, false);
      if (identity == null) return null;
      identities.add(identity);
      sessionIds.add(identity.session().path("sessionId").asString());
      deviceIds.add(identity.node().device());
      accountIds.add(identity.node().account());
    }
    for (String id : sessionIds) if (store.byId("session", id, true) == null) return null;
    for (String id : deviceIds) if (store.byId("device", id, true) == null) return null;
    for (String id : accountIds) if (store.byId("account", id, true) == null) return null;
    // A changed backing-session requires a fresh attempt, never an out-of-order extra lock.
    for (int i = 0; i < bindings.size(); i++)
      if (!identities.get(i).equals(targetIdentity(bindings.get(i), false))) return null;
    store.get("network_config", "organization", true);
    policyRevision.current();
    for (String ingress : new TreeSet<>(List.of(source.ingress(), target.ingress())))
      if (store.get("network_ingress", ingress, true) == null) return null;
    var sender = sourceSnapshot(source, true);
    var receiver = sourceSnapshot(target, true);
    for (var snapshot : new SourceSnapshot[] {sender, receiver}) {
      if (snapshot == null
          || !snapshot
              .target()
              .session()
              .path("sessionId")
              .equals(snapshot.target().ingress().path("sessionId"))) return null;
    }
    return new DeliverySnapshots(sender, receiver);
  }

  /** Real redeem evidence, including indexed expiry; caller owns the tenant-first transaction. */
  SourceSnapshot sourceSnapshot(TargetBinding binding, boolean lock) {
    var identity = targetIdentity(binding, lock);
    if (identity == null) return null;
    var identityExpiries =
        jdbc.queryForObject(
            "SELECT s.expires_at,d.expires_at,a.expires_at FROM iam.session s"
                + " JOIN iam.device d ON d.tenant_id=s.tenant_id AND d.id=?"
                + " JOIN iam.account a ON a.tenant_id=s.tenant_id AND a.id=? WHERE s.tenant_id=? AND s.id=?",
            (rs, i) -> {
              var values = new ArrayList<Instant>();
              for (int column = 1; column <= 3; column++)
                values.add(
                    rs.getTimestamp(column) == null
                        ? Instant.MAX
                        : rs.getTimestamp(column).toInstant());
              return List.copyOf(values);
            },
            UUID.fromString(identity.node().device()),
            UUID.fromString(identity.node().account()),
            TenantContext.require(),
            UUID.fromString(identity.session().path("id").asString()));
    ObjectNode configuration = store.get("network_config", "organization", lock);
    BigInteger revision = policyRevision.current();
    TargetSnapshot target = targetSnapshot(binding, lock);
    if (target == null) return null;
    var rows =
        jdbc.query(
            "SELECT id,expires_at FROM iam.network_ingress WHERE tenant_id=? AND lookup_key=?"
                + (lock ? " FOR UPDATE" : ""),
            (rs, i) ->
                new SourceSnapshot(
                    target,
                    rs.getObject(1, UUID.class),
                    rs.getTimestamp(2) == null ? null : rs.getTimestamp(2).toInstant(),
                    identityExpiries,
                    revision,
                    configuration),
            TenantContext.require(),
            binding.ingress());
    if (rows.size() != 1
        || rows.getFirst().ingressExpiry() == null
        || !clock.instant().isBefore(rows.getFirst().ingressExpiry())) return null;
    return rows.getFirst();
  }

  private boolean permitted(Check r, Map<Limit, Long> limits) {
    return permitted(r, limits, false);
  }

  private boolean permitted(Check r, Map<Limit, Long> limits, boolean desktopPair) {
    if (r == null
        || r.operation() == null
        || r.sender() == null
        || !validNumber(r.realm(), false)
        || !validNumber(r.sourceNode(), false)
        || !validNumber(r.local(), r.sender() == Sender.HUMAN)
        || r.sender() == Sender.HUMAN && !"0".equals(r.local())
        || r.bodyBytes() < 0
        || r.targetNodes() < 0
        || r.targetLocals() < 0
        || r.bodyBytes() > limits.get(Limit.BODY_BYTES)
        || r.bodyBytes() > limits.get(Limit.PAYLOAD_BYTES)
        || !config().path("enabled").asBoolean(true)
        || !live(node(r.sourceNode()), r.realm())) return false;
    if (r.operation() == Operation.CONNECT) return true;
    if (!validNumber(r.targetNode(), false) || !live(node(r.targetNode()), r.realm())) return false;
    ObjectNode policy = store.get("network_policy", r.sourceNode() + ":" + r.targetNode(), false);
    if (policy != null && !policy.path("allowed").asBoolean()) return false;
    if (r.operation() == Operation.BROADCAST) {
      // The dispatcher asks once per target node, retaining the full immutable fanout count.
      return config().path("broadcast").asBoolean(true)
          && r.targetNodes() > 0
          && r.targetNodes() == r.targetLocals()
          && r.targetNodes() <= limits.get(Limit.BROADCAST_NODES)
          && granted(r.sourceNode(), r.sender(), r.local(), Operation.BROADCAST);
    }
    if (r.targetNodes() != 1 || r.targetLocals() != 1) return false;
    return r.operation() != Operation.FIRST_CONTACT
        || config().path("firstContact").asBoolean(true)
            && (r.sender() == Sender.HUMAN
                || desktopPair
                || granted(r.sourceNode(), r.sender(), r.local(), Operation.FIRST_CONTACT));
  }

  record DeviceNetworkScope(String tenant, String device, String realm) {}

  DeviceNetworkScope configurationScope(String accessToken) {
    store.requireTransactionReleased();
    if (TenantContext.PLATFORM_TENANT.equals(TenantContext.require())) return denied();
    var identity = require(devices.access(accessToken));
    return transaction(
        () -> {
          enabled();
          require(devices.credential(identity.tenant(), identity.account(), identity.device()));
          var node = nodeByDevice(identity.device());
          if (node != null && (node.revoked() || !identity.account().equals(node.account())))
            return denied();
          var realms =
              jdbc.queryForList(
                  "SELECT realm::text FROM iam.network_realm WHERE tenant_id=?",
                  String.class,
                  TenantContext.require());
          if (realms.isEmpty()) throw new AurigaException(CommonErrors.NOT_FOUND);
          return new DeviceNetworkScope(identity.tenant(), identity.device(), realms.getFirst());
        });
  }

  String prepareRealm() {
    admin();
    return transaction(
        () -> {
          boolean created = ensureRealm(jdbc);
          String realm =
              jdbc.queryForObject(
                  "SELECT realm::text FROM iam.network_realm WHERE tenant_id=?",
                  String.class,
                  TenantContext.require());
          if (!validNumber(realm, false)) throw new AurigaException(CommonErrors.UNAVAILABLE);
          if (created) {
            audit.record(
                AuditEntry.builder("iam.network.realm.prepare").target("realm", realm).build());
          }
          return realm;
        });
  }

  static boolean ensureRealm(JdbcTemplate jdbc) {
    UUID tenant = TenantContext.require();
    return jdbc.update(
            """
            INSERT INTO iam.network_realm(tenant_id,realm)
            SELECT ?,nextval('iam.network_realm_number')::numeric+9223372036854775809
            WHERE NOT EXISTS (SELECT 1 FROM iam.network_realm WHERE tenant_id=?)
            ON CONFLICT (tenant_id) DO NOTHING
            """,
            tenant,
            tenant)
        == 1;
  }

  @Override
  public void configure(Configuration configuration) {
    admin();
    Objects.requireNonNull(configuration);
    for (var entry : configuration.limits().entrySet())
      if (entry.getValue() <= 0 || entry.getValue() > entry.getKey().defaultValue())
        throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    transaction(
        () -> {
          ObjectNode value =
              Json.object(
                  "enabled",
                  configuration.enabled(),
                  "firstContact",
                  configuration.firstContact(),
                  "broadcast",
                  configuration.broadcast(),
                  "limits",
                  configuration.limits());
          put("network_config", "organization", value, null);
          policyRevision.bump();
          record("configure", "organization", Map.of("configuration", value));
          return null;
        });
  }

  @Override
  public void nodePolicy(String source, String target, boolean allowed) {
    admin();
    validateNode(source);
    validateNode(target);
    transaction(
        () -> {
          if (node(source) == null || node(target) == null) return denied();
          put("network_policy", source + ":" + target, Json.object("allowed", allowed), null);
          policyRevision.bump();
          record("policy", source, Map.of("targetNode", target, "allowed", allowed));
          return null;
        });
  }

  @Override
  public void grant(
      String nodeId, Sender sender, String local, Operation operation, Instant expiry) {
    admin();
    grantKey(nodeId, sender, local, operation);
    if (expiry == null
        || !clock.instant().isBefore(expiry)
        || expiry.isAfter(clock.instant().plusSeconds(86400)))
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    transaction(
        () -> {
          Node node = node(nodeId);
          if (node == null || node.revoked()) return denied();
          put(
              "network_grant",
              grantKey(nodeId, sender, local, operation),
              Json.object("expiresAt", expiry.toString()),
              expiry);
          policyRevision.bump();
          record(
              "grant",
              nodeId,
              Map.of(
                  "sender",
                  sender.name(),
                  "local",
                  local,
                  "operation",
                  operation.name(),
                  "expiresAt",
                  expiry.toString()));
          return null;
        });
  }

  @Override
  public void withdraw(String nodeId, Sender sender, String local, Operation operation) {
    admin();
    String key = grantKey(nodeId, sender, local, operation);
    transaction(
        () -> {
          store.delete("network_grant", key);
          policyRevision.bump();
          record(
              "withdraw",
              nodeId,
              Map.of("sender", sender.name(), "local", local, "operation", operation.name()));
          return null;
        });
  }

  @Override
  public void revoke(String nodeId) {
    admin();
    validateNode(nodeId);
    transaction(
        () -> {
          jdbc.update(
              "UPDATE iam.network_node SET revoked=true WHERE tenant_id=? AND node=?",
              TenantContext.require(),
              number(nodeId));
          policyRevision.bump();
          record("revoke", nodeId, Map.of());
          return null;
        });
  }

  private boolean granted(String node, Sender sender, String local, Operation operation) {
    ObjectNode grant = store.get("network_grant", grantKey(node, sender, local, operation), false);
    return grant != null
        && clock.instant().isBefore(Instant.parse(grant.path("expiresAt").asString()));
  }

  private static String grantKey(String node, Sender sender, String local, Operation operation) {
    validateNode(node);
    if (sender == null
        || !validNumber(local, sender == Sender.HUMAN)
        || sender == Sender.HUMAN && !"0".equals(local)
        || operation != Operation.FIRST_CONTACT && operation != Operation.BROADCAST)
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    return node + ":" + sender.name() + ":" + local + ":" + operation.name();
  }

  private Map<Limit, Long> limits() {
    ObjectNode config = config();
    if (config.has("limits") && !config.path("limits").isObject())
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    var result = new EnumMap<Limit, Long>(Limit.class);
    for (Limit limit : Limit.values()) {
      var configured = config.path("limits").path(limit.name());
      if (config.path("limits").has(limit.name())
          && (!configured.isIntegralNumber() || !configured.canConvertToLong()))
        throw new AurigaException(CommonErrors.UNAVAILABLE);
      long value = config.path("limits").path(limit.name()).asLong(limit.defaultValue());
      if (value <= 0 || value > 9007199254740991L)
        throw new AurigaException(CommonErrors.UNAVAILABLE);
      // Previously persisted settings must not relax the platform ceiling either.
      result.put(limit, Math.min(value, limit.defaultValue()));
    }
    return result;
  }

  private ObjectNode config() {
    ObjectNode value = store.get("network_config", "organization", false);
    return value == null ? Json.object() : value;
  }

  private void enabled() {
    if (!config().path("enabled").asBoolean(true)) deny();
  }

  private boolean live(Node node, String realm) {
    if (node == null || node.revoked() || !node.realm().equals(realm)) return false;
    var credential =
        devices.credential(TenantContext.require().toString(), node.account(), node.device());
    return credential != null && clock.instant().isBefore(credential.expiresAt());
  }

  private boolean online(Node node) {
    return node != null
        && (!devices.standard(node.device())
            || devices.standardOnline(
                TenantContext.require().toString(), node.account(), node.device()));
  }

  private Node node(String id) {
    if (!validNumber(id, false)) return null;
    return loadNode("n.node=?", number(id));
  }

  private String installationNode(DeviceAccessAuthority.Identity identity, String key) {
    var nodes =
        jdbc.query(
            "SELECT node::text FROM iam.network_node WHERE tenant_id=? AND account_id=? AND installation_key=? AND NOT revoked",
            (rs, i) -> rs.getString(1),
            TenantContext.require(),
            UUID.fromString(identity.account()),
            key);
    return nodes.isEmpty() ? null : nodes.getFirst();
  }

  private Node nodeByDevice(String device) {
    return loadNode("n.device_id=?", UUID.fromString(device));
  }

  private Node loadNode(String predicate, Object argument) {
    var rows =
        jdbc.query(
            """
            SELECT r.realm::text,n.node::text,n.account_id::text,n.device_id::text,n.revoked
            FROM iam.network_node n JOIN iam.network_realm r USING (tenant_id)
            WHERE n.tenant_id=? AND
            """
                + predicate,
            (rs, i) ->
                new Node(
                    rs.getString(1),
                    rs.getString(2),
                    rs.getString(3),
                    rs.getString(4),
                    rs.getBoolean(5)),
            TenantContext.require(),
            argument);
    return rows.isEmpty() ? null : rows.getFirst();
  }

  private void put(String table, String key, ObjectNode value, Instant expiry) {
    ObjectNode existing = store.get(table, key, true);
    if (existing == null) store.insert(table, key, value, expiry);
    else {
      value.put("id", existing.path("id").asString());
      store.save(table, value);
      // IamStore.save intentionally does not update expiry. Grants use their canonical data TTL;
      // keep the indexed expiry synchronized for future bounded retention jobs.
      if (table.equals("network_grant"))
        jdbc.update(
            "UPDATE iam.network_grant SET expires_at=? WHERE tenant_id=? AND lookup_key=?",
            java.sql.Timestamp.from(expiry),
            TenantContext.require(),
            key);
    }
  }

  private <T> T transaction(Supplier<T> work) {
    store.requireTransactionReleased();
    return store.tx(
        () -> {
          // Serialize N1 authority decisions/mutations per tenant; credential locks always follow.
          store.lock("network-authority");
          return work.get();
        });
  }

  private void record(String action, String node, Map<String, ?> details) {
    var entry = AuditEntry.builder("iam.network." + action).target("node", node);
    details.forEach(entry::detail);
    audit.record(entry.build());
  }

  private static void caller(String... subjects) {
    var principal =
        AuthorizationRules.currentPrincipal()
            .orElseThrow(() -> new AurigaException(CommonErrors.UNAUTHENTICATED));
    if (!principal.isInternalService()
        || !TenantContext.PLATFORM_TENANT.equals(principal.tenantId())
        || !Set.of(subjects).contains(principal.subject())
        || TenantContext.PLATFORM_TENANT.equals(TenantContext.require())) deny();
  }

  private static void admin() {
    var principal =
        AuthorizationRules.currentPrincipal()
            .orElseThrow(() -> new AurigaException(CommonErrors.UNAUTHENTICATED));
    if (!principal.isAdminContext()
        || !principal.hasPermission("iam.network.manage")
        || !principal.tenantId().equals(TenantContext.require())
        || TenantContext.PLATFORM_TENANT.equals(principal.tenantId())) deny();
  }

  private DeviceAccessAuthority.Identity require(DeviceAccessAuthority.Identity identity) {
    if (identity == null
        || !TenantContext.require().toString().equals(identity.tenant())
        || !clock.instant().isBefore(identity.expiresAt())) return denied();
    return identity;
  }

  static boolean validNumber(String value, boolean zero) {
    return value != null
        && value.matches(zero ? "0|[1-9][0-9]{0,19}" : "[1-9][0-9]{0,19}")
        && new BigInteger(value).compareTo(MAX) <= 0;
  }

  private static BigDecimal number(String value) {
    return new BigDecimal(value);
  }

  private static void validateNode(String value) {
    if (!validNumber(value, false)) throw new AurigaException(CommonErrors.VALIDATION_FAILED);
  }

  private static Instant min(Instant a, Instant b) {
    return a.isBefore(b) ? a : b;
  }

  private static void deny() {
    throw new AurigaException(CommonErrors.FORBIDDEN);
  }

  private static <T> T denied() {
    deny();
    return null;
  }
}
