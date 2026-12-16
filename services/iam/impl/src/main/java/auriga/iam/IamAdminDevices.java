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

  // The current managed lineage owns the endpoint. Rotated credentials are history,
  // not extra installations. System endpoints have no user device row at all.
  private static final String ENDPOINTS =
      """
      WITH endpoints AS (
        SELECT d.tenant_id, d.id, d.data->>'accountId' AS owner, d.data->>'name' AS name,
               CASE WHEN m.id IS NOT NULL THEN 'managed'
                    WHEN d.data->>'kind'='dsh_connect' AND d.data->>'scope'='auriga.connect'
                      THEN 'field' ELSE 'client' END AS kind,
               m.lookup_key AS instance, n.node,
               (d.data->>'revoked'='true' OR m.data->>'revoked'='true') IS TRUE AS inactive,
               COALESCE(n.revoked,false) AS retired, n.installation_key IS NOT NULL AS retained,
               d.data->>'authorizationMode' AS mode, d.data->>'platform' AS platform,
               d.data->>'clientVersion' AS version, d.data->>'createdAt' AS created,
               d.data->>'lastSeenAt' AS seen, d.data->>'revokedAt' AS revoked_at
        FROM iam.device d
        LEFT JOIN iam.network_node n ON n.tenant_id=d.tenant_id AND n.device_id=d.id
          AND n.account_id::text=d.data->>'accountId'
        LEFT JOIN iam.managed_device m ON m.tenant_id=d.tenant_id
          AND d.data->>'deviceType'='managed' AND m.lookup_key=d.data->>'managedInstance'
          AND m.data->>'device'=d.id::text AND m.data->>'owner'=d.data->>'accountId'
          AND m.data->>'version'=d.data->>'managedVersion'
        WHERE d.tenant_id=? AND d.data->>'scope' ~ '(^| )auriga[.]connect( |$)'
          AND (m.id IS NOT NULL OR (COALESCE(d.data->>'deviceType','')<>'managed'
            AND (n.node IS NOT NULL OR (d.data->>'kind'='dsh_connect' AND d.data->>'scope'='auriga.connect'))))
        UNION ALL
        SELECT a.tenant_id, s.endpoint_id, a.id::text, '总部 DSH', 'system', a.instance_id::text,
               s.node, s.revoked, s.revoked, false, NULL, NULL, NULL, NULL, NULL, NULL
        FROM iam.platform_system_network_address s
        JOIN iam.platform_system_agent a ON a.tenant_id=s.tenant_id AND a.id=s.agent_id
        WHERE a.tenant_id=? AND a.role='headquarters' AND s.registered AND s.endpoint_id IS NOT NULL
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
                      "system".equals(kind) ? "总部" : member == null ? account : member,
                      "name",
                      "managed".equals(kind) ? "Managed DSH" : name == null ? "DSH" : name,
                      "endpointType",
                      kind,
                      "status",
                      inactive ? "revoked" : "active",
                      "online",
                      "unknown",
                      "accessMode",
                      "native_tx".equals(mode) || "manual".equals(mode) ? mode : "unknown");
              if (rs.getString("instance") != null) row.put("instanceId", rs.getString("instance"));
              if ("field".equals(kind)) {
                if (rs.getString("platform") != null) row.put("platform", rs.getString("platform"));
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
                      TenantContext.require(),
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
        && !"managed".equals(d.path("deviceType").asString())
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
            Set.of("native_tx", "manual").contains(mode) ? mode : "unknown");
    for (String key : List.of("platform", "clientVersion", "createdAt", "lastSeenAt", "revokedAt"))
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
