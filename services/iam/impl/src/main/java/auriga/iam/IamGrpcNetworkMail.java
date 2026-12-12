package auriga.iam;

import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.security.AuthenticatedOnly;
import auriga.contracts.iam.v1.*;
import io.grpc.stub.StreamObserver;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;

/** Tenant-scoped member addresses only. No system subjects, sessions or local numbers. */
public class IamGrpcNetworkMail
    extends NetworkMailDirectoryServiceGrpc.NetworkMailDirectoryServiceImplBase {
  private final IamStore store;
  private final DeviceAccessAuthority devices;
  private final Clock clock;
  private final JdbcTemplate jdbc;

  IamGrpcNetworkMail(IamStore store, DeviceAccessAuthority devices, Clock clock) {
    this.store = store;
    this.devices = devices;
    this.clock = clock;
    jdbc = store.networkJdbc();
  }

  @Override
  @AuthenticatedOnly
  public void listNetworkMailMembers(
      ListNetworkMailMembersRequest request,
      StreamObserver<ListNetworkMailMembersResponse> observer) {
    IamNetworkDirectory.collabCaller();
    var result = members(request);
    observer.onNext(result);
    observer.onCompleted();
  }

  ListNetworkMailMembersResponse members(ListNetworkMailMembersRequest r) {
    IamNetworkDirectory.collabCaller();
    var tenant = TenantContext.require();
    String actor = r.getActorId(), device = r.getDeviceId();
    store.requireTransactionReleased();
    if (r.getLimit() < 0
        || r.getLimit() > 50
        || r.getQuery().codePointCount(0, r.getQuery().length()) > 100)
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    if (devices.standard(device) && !devices.standardOnline(tenant.toString(), actor, device))
      deny();
    return store.tx(
        () -> {
          jdbc.execute("SET LOCAL statement_timeout='2000ms'");
          var id = devices.credential(tenant.toString(), actor, device);
          if (id == null || !clock.instant().isBefore(id.expiresAt())) deny();
          var config = store.get("network_config", "organization", false);
          if (config != null && !config.path("enabled").asBoolean(true)) deny();
          var stale = Timestamp.from(clock.instant().minus(Duration.ofDays(30)));
          var rows =
              jdbc.queryForList(
                  "SELECT n.node::text AS node, a.data->>'displayName' AS name "
                      + IamNetworkDirectory.REGISTERED
                      + " AND n.account_id=? AND n.device_id=?",
                  tenant,
                  stale,
                  stale,
                  UUID.fromString(actor),
                  UUID.fromString(device));
          if (rows.size() != 1) deny();
          var result =
              ListNetworkMailMembersResponse.newBuilder()
                  .setActor(member(actor, (String) rows.getFirst().get("name")));
          if (r.getLimit() == 0) return result.build();
          if (config != null && !config.path("firstContact").asBoolean(true)) return result.build();
          String recipient = r.getRecipientId();
          String after =
              r.getAfterId().isEmpty() ? "00000000-0000-0000-0000-000000000000" : r.getAfterId();
          var list =
              jdbc.query(
                  "SELECT DISTINCT a.id, a.data->>'displayName' AS name "
                      + IamNetworkDirectory.REGISTERED
                      + """
          AND a.id<>? AND a.id>? AND (?='' OR a.id::text=?)
          AND (strpos(lower(coalesce(a.data->>'displayName','')),lower(?))>0 OR a.id::text=?)
          AND NOT EXISTS (
            SELECT 1 FROM iam.network_policy p
            JOIN iam.network_node target ON target.tenant_id=p.tenant_id AND target.account_id=a.id AND NOT target.revoked
            WHERE p.tenant_id=n.tenant_id AND p.lookup_key=?||':'||target.node::text
              AND NOT coalesce((p.data->>'allowed')::boolean,false))
          ORDER BY a.id LIMIT ?
        """,
                  (rs, index) -> member(rs.getString(1), rs.getString(2)),
                  tenant,
                  stale,
                  stale,
                  UUID.fromString(actor),
                  UUID.fromString(after),
                  recipient,
                  recipient,
                  r.getQuery(),
                  r.getQuery(),
                  rows.getFirst().get("node"),
                  r.getLimit() + 1);
          if (list.size() > r.getLimit())
            result.setNextCursor(list.get(r.getLimit() - 1).getMemberId());
          return result.addAllItems(list.subList(0, Math.min(r.getLimit(), list.size()))).build();
        });
  }

  private static NetworkMailMember member(String id, String name) {
    String label = name == null || name.isBlank() ? id : name;
    if (label.codePointCount(0, label.length()) > 256)
      label = label.substring(0, label.offsetByCodePoints(0, 256));
    return NetworkMailMember.newBuilder().setMemberId(id).setDisplayName(label).build();
  }

  private static void deny() {
    throw new AurigaException(CommonErrors.FORBIDDEN);
  }
}
