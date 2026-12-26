package auriga.iam;

import auriga.common.audit.AuditEntry;
import auriga.common.audit.AuditLogger;
import auriga.common.context.TenantContext;
import java.math.BigInteger;
import java.time.Clock;
import java.util.*;
import tools.jackson.databind.node.ObjectNode;

/** Tenant-scoped network inventory. Only field terminals support credential revocation here. */
public class IamAdminDevices {
  private final IamStore store;
  private final Clock clock;
  private final AuditLogger audit;

  public IamAdminDevices(IamStore store, Clock clock, AuditLogger audit) {
    this.store = store;
    this.clock = clock;
    this.audit = audit;
  }

  public ObjectNode list(String member, String online) {
    return list(member, online, false);
  }

  public ObjectNode list(String member, String online, boolean network) {
    IamError.validate(member == null || member.length() <= 128);
    IamError.validate(online == null || Set.of("unknown", "online", "offline").contains(online));
    return store.tx(
        () ->
            Json.object(
                "items",
                (network
                        ? endpoints(null).stream()
                        : store.all("device").stream().filter(this::field).map(this::view))
                    .filter(
                        d ->
                            member == null
                                || member.isBlank()
                                || d.path("accountId").asString().equals(member)
                                || d.path("memberName")
                                    .asString()
                                    .toLowerCase(Locale.ROOT)
                                    .contains(member.toLowerCase(Locale.ROOT)))
                    .filter(d -> online == null || d.path("online").asString().equals(online))
                    .sorted(Comparator.comparing(d -> d.path("id").asString()))
                    .toList()));
  }

  public ObjectNode get(String id) {
    return store.tx(() -> view(require(id, false)));
  }

  public ObjectNode get(String id, boolean network) {
    if (!network) return get(id);
    return store.tx(
        () -> {
          var rows = endpoints(id);
          IamError.require(rows.size() == 1, "not_found", 404);
          return rows.getFirst();
        });
  }

  private static final String ENDPOINTS =
      """
      WITH endpoints AS (
        SELECT d.tenant_id, d.id, d.data->>'accountId' AS owner, d.data->>'name' AS name,
               CASE WHEN d.data->>'kind'='dsh_connect' AND d.data->>'scope'='auriga.connect'
                      THEN 'field' ELSE 'client' END AS kind,
               n.node,
               (d.data->>'revoked'='true') IS TRUE AS inactive,
               COALESCE(n.revoked,false) AS retired, n.installation_key IS NOT NULL AS retained,
               d.data->>'authorizationMode' AS mode, d.data->>'platform' AS platform,
               d.data->'desktopReport'->>'platform' AS reported_platform,
               d.data->>'clientVersion' AS version, d.data->>'createdAt' AS created,
               d.data->>'lastSeenAt' AS seen, d.data->>'revokedAt' AS revoked_at
        FROM iam.device d
        LEFT JOIN iam.network_node n ON n.tenant_id=d.tenant_id AND n.device_id=d.id
          AND n.account_id::text=d.data->>'accountId'
        WHERE d.tenant_id=? AND d.data->>'scope' ~ '(^| )auriga[.]connect( |$)'
          AND d.data->>'deviceType' IS DISTINCT FROM 'managed'
          AND d.data->'managedInstance' IS NULL AND d.data->'managedVersion' IS NULL
          AND (n.node IS NOT NULL OR (d.data->>'kind'='dsh_connect' AND d.data->>'scope'='auriga.connect'))
      )
      """;

  private List<ObjectNode> endpoints(String id) {
    var tenant = TenantContext.require();
    return store
        .networkJdbc()
        .query(
            ENDPOINTS
                + """
        SELECT e.*, r.realm::text AS realm, a.data->>'displayName' AS member
        FROM endpoints e LEFT JOIN iam.network_realm r USING (tenant_id)
        LEFT JOIN iam.account a ON a.tenant_id=e.tenant_id AND a.id::text=e.owner
        WHERE (?::text IS NULL OR e.id::text=?)
        """,
            (rs, index) -> {
              String kind = rs.getString("kind");
              String account = rs.getString("owner");
              String name = rs.getString("name");
              String member = rs.getString("member");
              String mode = rs.getString("mode");
              boolean inactive = rs.getBoolean("inactive");
              var row =
                  Json.object(
                      "id",
                      rs.getString("id"),
                      "accountId",
                      account,
                      "memberName",
                      member == null ? account : member,
                      "name",
                      name == null ? "DSH" : name,
                      "endpointType",
                      kind,
                      "status",
                      inactive ? "revoked" : "active",
                      "online",
                      "unknown",
                      "accessMode",
                      accessMode(mode));
              if ("field".equals(kind)) {
                putPlatform(row, rs.getString("platform"), rs.getString("reported_platform"));
                if (rs.getString("version") != null)
                  row.put("clientVersion", rs.getString("version"));
              }
              if (rs.getString("created") != null) row.put("createdAt", rs.getString("created"));
              if (rs.getString("seen") != null) row.put("lastSeenAt", rs.getString("seen"));
              if (rs.getString("revoked_at") != null)
                row.put("revokedAt", rs.getString("revoked_at"));
              if (rs.getString("node") != null) {
                var node =
                    new Node(
                        rs.getString("node"),
                        rs.getString("realm"),
                        rs.getBoolean("retired") || (inactive && !rs.getBoolean("retained")));
                row.put("networkNode", node.number());
                if (!node.hidden()) row.put("systemAddress", node.address());
              }
              return row;
            },
            tenant,
            id,
            id);
  }

  /** Authenticated edge delegation only; never exposes tickets or device credentials. */
  public ObjectNode connectionBindings() {
    return store.tx(
        () -> {
          var rows =
              store
                  .networkJdbc()
                  .query(
                      ENDPOINTS
                          + """
                      SELECT i.lookup_key,i.data::text FROM iam.network_ingress i
                      JOIN endpoints e ON e.tenant_id=i.tenant_id AND e.id::text=i.data->>'device'
                      WHERE e.kind='field' OR e.node::text=i.data->>'node'
                      ORDER BY i.id LIMIT 10001
                      """,
                      (rs, index) -> {
                        var data = Json.read(rs.getString(2));
                        return Json.object(
                            "device",
                            data.path("device").asString(),
                            "serverId",
                            data.path("serverId").asString(),
                            "clientId",
                            data.path("clientId").asString(),
                            "account",
                            data.path("account").asString(),
                            "ingress",
                            rs.getString(1));
                      },
                      TenantContext.require());
          if (rows.size() > 10000)
            throw new auriga.common.error.AurigaException(
                auriga.common.error.CommonErrors.UNAVAILABLE);
          return Json.object("items", rows);
        });
  }

  public ObjectNode revoke(String id) {
    return store.tx(
        () -> {
          // Same first lock as network redemption; invalidate policy before publishing success.
          store.lock("network-authority");
          ObjectNode d = require(id, true);
          boolean changed = !d.path("revoked").asBoolean();
          if (changed) {
            d.put("revoked", true);
            d.put("revokedAt", clock.instant().toString());
            store.save("device", d);
          }
          int nodes =
              store
                  .networkJdbc()
                  .update(
                      "UPDATE iam.network_node SET revoked=true WHERE tenant_id=? AND device_id=? AND NOT revoked",
                      TenantContext.require(),
                      UUID.fromString(id));
          if (changed || nodes > 0) {
            new IamNetworkPolicyRevision(store).bump();
            audit.record(AuditEntry.builder("iam.device.revoke").target("device", id).build());
          }
          return view(d);
        });
  }

  private boolean field(ObjectNode d) {
    return "dsh_connect".equals(d.path("kind").asString())
        && DeviceAccessAuthority.memberDevice(d)
        && "auriga.connect".equals(d.path("scope").asString());
  }

  private ObjectNode require(String id, boolean lock) {
    try {
      id = UUID.fromString(id).toString();
    } catch (IllegalArgumentException invalid) {
      throw IamError.error("not_found", 404);
    }
    ObjectNode d = store.byId("device", id, lock);
    IamError.require(d != null && field(d), "not_found", 404);
    return d;
  }

  private record Node(String number, String realm, boolean hidden) {
    String address() {
      return "aur1:"
          + new BigInteger(realm).toString(16)
          + "."
          + new BigInteger(number).toString(16)
          + ".0";
    }
  }

  // Presentation only. Keep the standard device grant distinct for token and refresh checks.
  private static String accessMode(String mode) {
    if ("native_tx".equals(mode)) return "native_tx";
    if ("manual".equals(mode) || StandardDevices.MODE.equals(mode)) return "manual";
    return "unknown";
  }

  // Keep both device views consistent with the release inventory. Network consumers
  // only need this installation fact, not the installation ID or update history.
  private static void putPlatform(ObjectNode row, String registered, String reported) {
    String value = DesktopDeviceReports.supportedPlatform(reported) ? reported : registered;
    if (value != null) row.put("platform", value);
  }

  private ObjectNode view(ObjectNode d) {
    String account = d.path("accountId").asString();
    ObjectNode owner = store.byId("account", account, false);
    String mode = d.path("authorizationMode").asString();
    var v =
        Json.object(
            "id",
            d.path("id").asString(),
            "accountId",
            account,
            "memberName",
            owner == null ? account : owner.path("displayName").asString(account),
            "name",
            d.path("name").asString("DSH"),
            "status",
            d.path("revoked").asBoolean() ? "revoked" : "active",
            "online",
            "unknown",
            "accessMode",
            accessMode(mode));
    putPlatform(
        v,
        d.path("platform").asString(null),
        d.path("desktopReport").path("platform").asString(null));
    for (String key : List.of("clientVersion", "createdAt", "lastSeenAt", "revokedAt"))
      if (d.has(key)) v.put(key, d.path(key).asString());
    if (d.has("desktopReport")) v.set("desktopReport", d.path("desktopReport").deepCopy());
    var nodes =
        store
            .networkJdbc()
            .query(
                """
                SELECT n.node::text, r.realm::text, n.revoked OR (n.installation_key IS NULL AND ?)
                FROM iam.network_node n JOIN iam.network_realm r USING (tenant_id)
                WHERE n.tenant_id=? AND n.device_id=?
                """,
                (rs, i) -> new Node(rs.getString(1), rs.getString(2), rs.getBoolean(3)),
                d.path("revoked").asBoolean(),
                TenantContext.require(),
                UUID.fromString(d.path("id").asString()));
    if (!nodes.isEmpty()) {
      var node = nodes.getFirst();
      v.put("networkNode", node.number());
      if (!node.hidden()) {
        v.put("systemAddress", node.address());
      }
    }
    return v;
  }
}
