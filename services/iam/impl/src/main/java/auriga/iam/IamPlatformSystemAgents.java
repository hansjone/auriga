package auriga.iam;

import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.persistence.UuidV7;
import auriga.common.security.AuthorizationRules;
import auriga.contracts.node.v1.DshInstanceMode;
import auriga.contracts.node.v1.SharedDshBinding;
import auriga.contracts.node.v1.SharedDshSessionBinding;
import auriga.iam.api.CredentialInstallationScope;
import auriga.iam.api.PermissionResolver;
import auriga.iam.api.PlacementAuthorization;
import auriga.iam.api.PlatformSystemAgents;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.UUID;
import tools.jackson.databind.node.ObjectNode;

/** The database role owns these records. They have no login identity, password, or bearer token. */
final class IamPlatformSystemAgents implements PlatformSystemAgents {
  private static final String HEADQUARTERS = "headquarters";
  private static final String AGENT_COLUMNS =
      "id, role, runtime_session, placement_id, instance_id";

  private final IamStore store;
  private final SessionManager sessions;
  private final PermissionResolver permissions;
  private final PlacementAuthorization admin;
  private final CredentialInstallationScope installation;
  private final Clock clock;

  IamPlatformSystemAgents(
      IamStore store,
      SessionManager sessions,
      PermissionResolver permissions,
      PlacementAuthorization admin,
      CredentialInstallationScope installation,
      Clock clock) {
    this.store = store;
    this.sessions = sessions;
    this.permissions = permissions;
    this.admin = admin;
    this.installation = installation;
    this.clock = clock;
  }

  @Override
  public Agent ensureHeadquarters() {
    admin.requireHeadquartersAccess();
    return store.tx(
        () -> {
          var jdbc = store.networkJdbc();
          jdbc.update(
              """
              INSERT INTO iam.platform_system_agent(tenant_id,id,role,runtime_session)
              VALUES (?,?,?,?) ON CONFLICT (role) DO NOTHING
              """,
              TenantContext.require(),
              UuidV7.next(),
              HEADQUARTERS,
              UuidV7.next());
          var agents =
              jdbc.query(
                  "SELECT "
                      + AGENT_COLUMNS
                      + " FROM iam.platform_system_agent WHERE tenant_id=? AND role=?",
                  IamPlatformSystemAgents::agent,
                  TenantContext.require(),
                  HEADQUARTERS);
          if (agents.size() != 1) throw new AurigaException(CommonErrors.CONFLICT);
          return agents.getFirst();
        });
  }

  @Override
  public Agent find(UUID subject) {
    if (!installation.permits(TenantContext.require())) return null;
    return store.tx(() -> findInside(subject));
  }

  @Override
  public Agent bindHeadquarters(UUID subject, UUID placement, UUID instance) {
    admin.requireHeadquartersAccess();
    return store.tx(
        () -> {
          int updated =
              store
                  .networkJdbc()
                  .update(
                      """
              UPDATE iam.platform_system_agent SET placement_id=?,instance_id=?
              WHERE tenant_id=? AND id=? AND role=?
                AND ((placement_id IS NULL AND instance_id IS NULL)
                  OR (placement_id=? AND instance_id=?))
              """,
                      placement,
                      instance,
                      TenantContext.require(),
                      subject,
                      HEADQUARTERS,
                      placement,
                      instance);
          if (updated != 1) throw new AurigaException(CommonErrors.CONFLICT);
          return findInside(subject);
        });
  }

  @Override
  public NetworkAddress reserveNetworkAddress(SharedDshBinding binding) {
    UUID partition = TenantContext.require();
    if (!installation.permits(partition)
        || !partition.toString().equals(binding.getTenantId())
        || binding.getMode() != DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED) denied();
    return store.tx(
        () -> {
          store.lock("network-authority");
          var subject = UUID.fromString(binding.getMemberId());
          var agent = findInside(subject);
          if (agent == null
              || agent.placement() == null
              || !agent.placement().toString().equals(binding.getPlacementId())
              || !agent.instance().toString().equals(binding.getPhysicalInstanceId())) denied();
          var config = store.get("network_config", "organization", false);
          if (config != null && !config.path("enabled").asBoolean(true)) denied();

          var jdbc = store.networkJdbc();
          var present =
              jdbc.query(
                  """
              SELECT r.realm::text,a.node::text
              FROM iam.platform_system_network_address a JOIN iam.network_realm r USING (tenant_id)
              WHERE a.tenant_id=? AND a.agent_id=?
              """,
                  (row, index) ->
                      new NetworkAddress(row.getString(1), row.getString(2), agent.role()),
                  partition,
                  subject);
          if (!present.isEmpty()) return present.getFirst();

          IamNetworkAuthority.ensureRealm(jdbc);
          var reserved =
              jdbc.query(
                  """
              WITH allocated AS (
                UPDATE iam.network_realm SET next_node=next_node+1
                WHERE tenant_id=? AND next_node<=18446744073709551615
                RETURNING tenant_id,realm,(next_node-1) AS node
              ), reserved AS (
                INSERT INTO iam.platform_system_network_address(tenant_id,agent_id,node)
                SELECT tenant_id,?,node FROM allocated
                RETURNING node
              )
              SELECT realm::text,reserved.node::text FROM allocated JOIN reserved USING (node)
              """,
                  (row, index) ->
                      new NetworkAddress(row.getString(1), row.getString(2), agent.role()),
                  partition,
                  subject);
          if (reserved.isEmpty()) throw new AurigaException(CommonErrors.UNAVAILABLE);
          return reserved.getFirst();
        });
  }

  private TokenService tokens;
  private IamDeviceNetworkInstallation networkInstallation;

  IamPlatformSystemAgents withNetwork(
      TokenService signer, IamDeviceNetworkInstallation projection) {
    tokens = signer;
    networkInstallation = projection;
    return this;
  }

  @Override
  public java.util.function.Supplier<NetworkLease> acquireNetworkLease(
      UUID host, SharedDshBinding binding, java.util.Map<String, String> profile, String confirm) {
    if (tokens == null
        || networkInstallation == null
        || binding.getEpoch() <= 0
        || binding.getRevision() <= 0) throw new AurigaException(CommonErrors.UNAVAILABLE);
    var subject = UUID.fromString(binding.getMemberId());
    return store.tx(
        () -> {
          var card = SystemNetwork.profile(profile);
          var address = reserveNetworkAddress(binding);
          var agent = findInside(subject);
          var until =
              clock.instant().plusSeconds(300).truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
          // A pending initialization may be replaced only before first durable commit.
          // Its one-shot challenge is not reissued after confirmation, even on host changes.
          if (!confirm.isEmpty()) {
            int accepted =
                store
                    .networkJdbc()
                    .update(
                        """
                UPDATE iam.platform_system_network_address SET bootstrap_id=NULL
                WHERE tenant_id=? AND agent_id=? AND registered AND NOT revoked
                    AND placement_epoch=? AND placement_revision=? AND host_node=?
                    AND expires_at>? AND bootstrap_id::text=?
                """,
                        TenantContext.require(),
                        subject,
                        binding.getEpoch(),
                        binding.getRevision(),
                        host,
                        Timestamp.from(clock.instant()),
                        confirm);
            if (accepted != 1) denied();
          }
          var endpoints =
              store
                  .networkJdbc()
                  .query(
                      """
        UPDATE iam.platform_system_network_address
        SET endpoint_id=COALESCE(endpoint_id,?),host_node=?,
            bootstrap_id=CASE WHEN endpoint_id IS NULL OR bootstrap_id IS NOT NULL THEN ? ELSE NULL END,
            placement_epoch=?,placement_revision=?,expires_at=?
        WHERE tenant_id=? AND agent_id=? AND NOT revoked
          AND (placement_epoch IS NULL OR (placement_epoch,placement_revision)<=(?,?))
        RETURNING endpoint_id,COALESCE(bootstrap_id::text,'')
        """,
                      (rs, i) -> java.util.Map.entry(rs.getObject(1, UUID.class), rs.getString(2)),
                      UuidV7.next(),
                      host,
                      UuidV7.next(),
                      binding.getEpoch(),
                      binding.getRevision(),
                      Timestamp.from(until),
                      TenantContext.require(),
                      subject,
                      binding.getEpoch(),
                      binding.getRevision());
          if (endpoints.size() != 1) denied();
          var endpoint = endpoints.getFirst().getKey();
          var bootstrap = endpoints.getFirst().getValue();
          if (!card.isEmpty())
            store
                .networkJdbc()
                .update(
                    """
              UPDATE iam.platform_system_network_address SET directory_profile=?::jsonb,profile_version=profile_version+1
              WHERE tenant_id=? AND agent_id=? AND directory_profile IS DISTINCT FROM ?::jsonb
              """,
                    card.toString(),
                    TenantContext.require(),
                    subject,
                    card.toString());
          var origin =
              networkInstallation
                  .read(
                      new IamNetworkAuthority.DeviceNetworkScope(
                          TenantContext.require().toString(), endpoint.toString(), address.realm()))
                  .path("platformOrigin")
                  .asString();
          // Deferred until NodeControl and Workspace have released their transaction locks.
          UUID tenant = TenantContext.require();
          return () -> {
            String token =
                tokens.systemNetwork(
                    tenant,
                    subject,
                    endpoint,
                    host,
                    bootstrap,
                    binding.getEpoch(),
                    binding.getRevision(),
                    until);
            return new NetworkLease(
                address,
                endpoint,
                agent.runtimeSession(),
                origin,
                token,
                until.getEpochSecond(),
                bootstrap);
          };
        });
  }

  @Override
  public UUID openHeadquarters(UUID subject) {
    admin.requireHeadquartersAccess();
    var caller = AuthorizationRules.currentPrincipal().orElseThrow();
    UUID actor = UUID.fromString(caller.subject());
    UUID session = UUID.fromString(caller.sessionId());
    return store.tx(
        () -> {
          var agent = findInside(subject);
          if (agent == null || agent.placement() == null)
            throw new AurigaException(CommonErrors.CONFLICT);
          var now = clock.instant();
          var login = sessions.activeById(session.toString());
          requireOperator(login, actor, TenantContext.require());
          var until = now.plusSeconds(3600);
          var loginExpiry = Instant.parse(login.path("expiresAt").asString());
          if (loginExpiry.isBefore(until)) until = loginExpiry;
          if (!until.isAfter(now)) denied();
          var jdbc = store.networkJdbc();
          jdbc.update(
              "DELETE FROM iam.platform_system_agent_operator WHERE tenant_id=? AND expires_at<=?",
              TenantContext.require(),
              Timestamp.from(now));
          UUID handle = UuidV7.next();
          jdbc.update(
              """
              INSERT INTO iam.platform_system_agent_operator
                (tenant_id,handle,agent_id,actor_id,admin_session,expires_at)
              VALUES(?,?,?,?,?,?)
              """,
              TenantContext.require(),
              handle,
              subject,
              actor,
              session,
              Timestamp.from(until));
          return handle;
        });
  }

  @Override
  public UUID resolveHeadquartersOperator(UUID subject, UUID handle) {
    if (!installation.permits(TenantContext.require())) denied();
    return store.tx(
        () -> {
          var jdbc = store.networkJdbc();
          var rows =
              jdbc.queryForList(
                  """
              SELECT actor_id, admin_session
              FROM iam.platform_system_agent_operator
              WHERE tenant_id=? AND handle=? AND agent_id=? AND expires_at>?
              """,
                  TenantContext.require(),
                  handle,
                  subject,
                  Timestamp.from(clock.instant()));
          if (rows.size() != 1) denied();
          var row = rows.getFirst();
          requireOperator(
              sessions.activeById(row.get("admin_session").toString()),
              (UUID) row.get("actor_id"),
              TenantContext.require());
          var agent = findInside(subject);
          if (agent == null || agent.placement() == null) denied();
          return agent.runtimeSession();
        });
  }

  Agent forRuntime(SharedDshSessionBinding binding) {
    if (!installation.permits(TenantContext.require())) return null;
    var agent = findInside(UUID.fromString(binding.getMemberId()));
    if (agent == null) return null;
    if (agent.placement() == null
        || binding.getMode() != DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED
        || !binding.getTenantId().equals(TenantContext.require().toString())
        || !binding.getPlatformSessionId().equals(agent.runtimeSession().toString())
        || !binding.getPlacementId().equals(agent.placement().toString())
        || !binding.getPhysicalInstanceId().equals(agent.instance().toString())) denied();
    return agent;
  }

  private void requireOperator(ObjectNode login, UUID actor, UUID partition) {
    if (login == null
        || !actor.toString().equals(login.path("accountId").asString())
        || !partition.toString().equals(login.path("tenantId").asString())
        || !"admin".equals(login.path("audience").asString())
        || login.has("managedInstance")
        || !permissions
            .resolve(partition, actor.toString(), "admin")
            .contains(PlacementAuthorization.HEADQUARTERS_ACCESS)) denied();
  }

  private Agent findInside(UUID subject) {
    var agents =
        store
            .networkJdbc()
            .query(
                "SELECT "
                    + AGENT_COLUMNS
                    + " FROM iam.platform_system_agent WHERE tenant_id=? AND id=?",
                IamPlatformSystemAgents::agent,
                TenantContext.require(),
                subject);
    return agents.isEmpty() ? null : agents.getFirst();
  }

  private static Agent agent(ResultSet row, int index) throws SQLException {
    return new Agent(
        row.getObject("id", UUID.class),
        row.getString("role"),
        row.getObject("runtime_session", UUID.class),
        row.getObject("placement_id", UUID.class),
        row.getObject("instance_id", UUID.class));
  }

  private static void denied() {
    throw new AurigaException(CommonErrors.FORBIDDEN);
  }
}
