package auriga.iam;

import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.persistence.UuidV7;
import auriga.common.security.AuthorizationRules;
import auriga.contracts.node.v1.DshInstanceMode;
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
