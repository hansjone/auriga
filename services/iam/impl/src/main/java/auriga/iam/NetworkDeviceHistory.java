package auriga.iam;

import auriga.common.context.TenantContext;
import java.math.BigDecimal;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * A retained device can identify a historical connection, never authorize live traffic. Caller
 * still verifies current connection, device and session independently.
 */
final class NetworkDeviceHistory {
  private NetworkDeviceHistory() {}

  record Endpoint(UUID device, String session) {}

  static Endpoint successor(JdbcTemplate jdbc, UUID owner, UUID previous, String node) {
    var rows =
        jdbc.query(
            """
        SELECT n.device_id,d.data->>'sessionId'
        FROM iam.network_previous_device h
        JOIN iam.network_node n USING(tenant_id,node)
        JOIN iam.device d ON d.tenant_id=n.tenant_id AND d.id=n.device_id
        WHERE h.tenant_id=? AND h.device_id=? AND h.node=? AND n.account_id=?
          AND n.installation_key IS NOT NULL AND NOT n.revoked
        """,
            (rs, i) -> new Endpoint(rs.getObject(1, UUID.class), rs.getString(2)),
            TenantContext.require(),
            previous,
            new BigDecimal(node),
            owner);
    return rows.isEmpty() ? null : rows.getFirst();
  }

  static boolean sameInstallation(
      JdbcTemplate jdbc,
      UUID owner,
      String node,
      UUID previous,
      UUID originalSession,
      UUID device,
      UUID session) {
    if (previous.equals(device)) return originalSession.equals(session);
    var endpoint = successor(jdbc, owner, previous, node);
    return endpoint != null
        && device.equals(endpoint.device())
        && session.toString().equals(endpoint.session());
  }
}
