package auriga.iam;

import auriga.common.context.TenantContext;
import auriga.contracts.node.v1.DshInstanceMode;
import auriga.iam.api.NetworkAuthority.Node;
import auriga.workspace.api.SharedDshAuthority;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.node.ObjectNode;

/**
 * An IAM system endpoint never creates or authenticates as a device, account or login session. The
 * existing transport owner/endpoint/session slots carry the independently bound system IDs.
 */
final class SystemNetwork {
  private final IamStore store;
  private final TokenService tokens;
  private final ObjectProvider<SharedDshAuthority> workspace;
  private final Clock clock;

  SystemNetwork(
      IamStore store,
      TokenService tokens,
      ObjectProvider<SharedDshAuthority> workspace,
      Clock clock) {
    this.store = store;
    this.tokens = tokens;
    this.workspace = workspace;
    this.clock = clock;
  }

  record Lease(
      Node node,
      UUID runtime,
      UUID placement,
      UUID instance,
      long epoch,
      long revision,
      Instant until,
      boolean registered,
      UUID host,
      String bootstrap) {
    DeviceAccessAuthority.Identity transport() {
      return new DeviceAccessAuthority.Identity(
          TenantContext.require().toString(), node.account(), node.device(), until);
    }

    DeviceAccessAuthority.CredentialSnapshot snapshot() {
      return new DeviceAccessAuthority.CredentialSnapshot(transport(), runtime.toString());
    }

    boolean matches(ObjectNode evidence) {
      return host.toString().equals(evidence.path("systemHost").asString(""))
          && bootstrap.equals(evidence.path("systemBootstrap").asString(""))
          && evidence.path("placementEpoch").asLong() == epoch
          && evidence.path("placementRevision").asLong() == revision;
    }

    boolean current(Clock clock) {
      return !node.revoked() && clock.instant().isBefore(until);
    }
  }

  private static final String SYSTEM =
      """
      FROM iam.platform_system_network_address n
      JOIN iam.network_realm r USING (tenant_id)
      JOIN iam.platform_system_agent a ON a.tenant_id=n.tenant_id AND a.id=n.agent_id
      WHERE n.tenant_id=? AND a.role='headquarters' AND n.endpoint_id IS NOT NULL
      """;

  Lease find(String node) {
    var rows =
        store
            .networkJdbc()
            .query(
                """
       SELECT r.realm::text,n.node::text,a.id::text,n.endpoint_id::text,n.revoked,
              a.runtime_session,a.placement_id,a.instance_id,n.placement_epoch,n.placement_revision,n.expires_at,n.registered,n.host_node,COALESCE(n.bootstrap_id::text,'')
       """
                    + SYSTEM
                    + (node == null ? "" : " AND n.node=?"),
                (rs, i) ->
                    new Lease(
                        new Node(
                            rs.getString(1),
                            rs.getString(2),
                            rs.getString(3),
                            rs.getString(4),
                            rs.getBoolean(5),
                            true),
                        rs.getObject(6, UUID.class),
                        rs.getObject(7, UUID.class),
                        rs.getObject(8, UUID.class),
                        rs.getLong(9),
                        rs.getLong(10),
                        rs.getTimestamp(11).toInstant(),
                        rs.getBoolean(12),
                        rs.getObject(13, UUID.class),
                        rs.getString(14)),
                node == null
                    ? new Object[] {TenantContext.require()}
                    : new Object[] {TenantContext.require(), new BigDecimal(node)});
    return rows.size() == 1 ? rows.getFirst() : null;
  }

  /**
   * A historical anchor survives expiry or revocation. It can never become a fresh authorization.
   */
  static boolean owns(
      JdbcTemplate jdbc, String realm, String node, UUID owner, UUID endpoint, UUID session) {
    return Boolean.TRUE.equals(
        jdbc.queryForObject(
            "SELECT EXISTS (SELECT 1 "
                + SYSTEM
                + " AND n.registered AND r.realm=? AND n.node=? AND a.id=? AND n.endpoint_id=? AND a.runtime_session=?)",
            Boolean.class,
            TenantContext.require(),
            new BigDecimal(realm),
            new BigDecimal(node),
            owner,
            endpoint,
            session));
  }

  static ObjectNode profile(java.util.Map<String, String> fields) {
    var limits =
        java.util.Map.of(
            "displayName",
            120,
            "publicId",
            80,
            "department",
            120,
            "clientLabel",
            80,
            "description",
            480);
    var card = Json.object();
    fields.forEach(
        (key, value) -> {
          if (!limits.containsKey(key)
              || value.codePointCount(0, value.length()) > limits.get(key)
              || value.chars().anyMatch(Character::isISOControl))
            throw new auriga.common.error.AurigaException(
                auriga.common.error.CommonErrors.VALIDATION_FAILED);
          card.put(key, value.strip());
        });
    return card;
  }

  boolean usable(Lease lease) {
    return lease != null && lease.registered() && lease.current(clock);
  }

  boolean online(Lease lease) {
    store.requireTransactionReleased();
    if (lease == null || !lease.current(clock)) return false;
    var authority = workspace.getIfAvailable();
    if (authority == null) return false;
    SharedDshAuthority.Placement state;
    try {
      state =
          authority.resolveNetwork(
              UUID.fromString(lease.node().account()),
              lease.placement(),
              lease.runtime(),
              lease.host());
    } catch (auriga.common.error.AurigaException error) {
      if (java.util.Set.of(
              "shared.revoked", "shared.binding_mismatch", "common.not_found", "common.forbidden")
          .contains(error.errorCode().code())) return false;
      throw error;
    }
    if (state == null || !"ready".equals(state.state())) return false;
    var b = state.binding();
    return b.getMode() == DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED
        && b.getTenantId().equals(TenantContext.require().toString())
        && b.getMemberId().equals(lease.node().account())
        && b.getPlacementId().equals(lease.placement().toString())
        && b.getPhysicalInstanceId().equals(lease.instance().toString())
        && b.getEpoch() == lease.epoch()
        && b.getRevision() == lease.revision();
  }

  Lease access(String raw, boolean requireRegistered) {
    if (raw == null || raw.isBlank() || raw.length() > 16384) return null;
    var claims = tokens.verify(raw);
    if (!DeviceAccessAuthority.platformAudience(claims)
        || !"service_account".equals(claims.path("ptyp").asString())
        || !"service".equals(claims.path("ctx").asString())
        || !"auriga.system.network".equals(claims.path("scope").asString())
        || claims.has("did")
        || claims.has("sid")
        || !TenantContext.require().toString().equals(claims.path("tid").asString())) return null;
    var lease = store.tx(() -> find(null));
    if (lease == null
        || requireRegistered && !lease.registered()
        || !lease.node().account().equals(claims.path("sub").asString())
        || !lease.node().device().equals(claims.path("systemEndpoint").asString())
        || !lease.matches(claims)
        || !online(lease)) return null;
    return store.tx(
        () -> {
          var config = store.get("network_config", "organization", false);
          if (config != null && !config.path("enabled").asBoolean(true)) return null;
          return lease.current(clock) && lease.equals(find(null)) ? lease : null;
        });
  }
}
