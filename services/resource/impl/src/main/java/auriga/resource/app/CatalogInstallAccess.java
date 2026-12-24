package auriga.resource.app;

import static auriga.resource.persistence.ResourceWorkflowStore.number;
import static auriga.resource.web.ResourceBody.*;

import auriga.common.error.*;
import auriga.common.persistence.UuidV7;
import auriga.common.security.AurigaPrincipal;
import auriga.resource.persistence.*;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Desktop grants never alter cloud visibility, upload ownership, or release approval. */
public final class CatalogInstallAccess {
  public static final String MANAGE = "resource.distributions.manage";

  static final String LISTED =
      """
    \sAND p.kind IN ('plugin','skill') AND p.enabled AND NOT p.archived
    AND EXISTS (SELECT 1 FROM resource.catalog_version release_v
       WHERE release_v.tenant_id=p.tenant_id AND release_v.package_id=p.id
       AND release_v.id=p.default_version_id AND release_v.state='published')
    """;
  // Saving an unrelated policy field must never relax an inherited group or tenant grant.
  // Only an explicit personal grant (or an approved request below) bypasses that prerequisite.
  static final String DIRECT =
      """
    (:installAccount=ANY(p.install_members)
      OR ((NOT :limited OR NOT p.install_requires_read)
        AND (p.install_scope='tenant' OR (p.install_scope='members' AND NOT :external)
          OR p.install_groups && CAST(:groups AS uuid[]))))
    """;
  private static final String LIVE_GRANT =
      """
    ir.tenant_id=p.tenant_id AND ir.package_id=p.id AND ir.account_id=:installAccount
    AND ir.status='approved' AND (ir.expires_at IS NULL OR ir.expires_at>:accessNow)
    """;

  // Personal approvals follow updates only when they require no new capabilities.
  private static String coveringGrants(String versionColumn) {
    return """
    FROM resource.catalog_install_request ir
    JOIN resource.catalog_version access_v ON access_v.tenant_id=ir.tenant_id AND access_v.package_id=ir.package_id
    WHERE
    """
        + LIVE_GRANT
        + " AND access_v.id="
        + versionColumn
        + " AND ir.permissions @> (access_v.manifest->'permissions') ";
  }

  static final String VERSION_VISIBLE =
      "(" + DIRECT + " OR EXISTS (SELECT 1 " + coveringGrants("v.id") + "))";
  static final String PACKAGE_VISIBLE =
      "("
          + DIRECT
          + " OR EXISTS (SELECT 1 FROM resource.catalog_install_request ir WHERE "
          + LIVE_GRANT
          + "))";
  static final String VISIBLE = " AND " + PACKAGE_VISIBLE;
  private static final String EFFECTIVE =
      """
    CASE WHEN q.status='approved' AND q.expires_at<=:now THEN 'expired' ELSE q.status END
    """;
  private final ResourceAccess access;
  private final ResourceStore tx;
  private final ResourceWorkflowStore db;
  private final ResourceOperations operations;
  private final CatalogWorkflow catalog;
  private final Clock clock;
  private final ResourceCursor cursors;

  CatalogInstallAccess(
      ResourceAccess access,
      ResourceStore tx,
      ResourceWorkflowStore db,
      ResourceOperations operations,
      CatalogWorkflow catalog,
      Clock clock,
      ResourceCursor cursors) {
    this.access = access;
    this.tx = tx;
    this.db = db;
    this.operations = operations;
    this.catalog = catalog;
    this.clock = clock;
    this.cursors = cursors;
  }

  private static AurigaException conflict() {
    return new AurigaException(CommonErrors.CONFLICT);
  }

  private static AurigaException forbidden() {
    return new AurigaException(CommonErrors.FORBIDDEN);
  }

  private static String array(Collection<UUID> values) {
    return "{" + String.join(",", values.stream().map(UUID::toString).toList()) + "}";
  }

  private static Set<UUID> ids(ObjectNode n, String field) {
    var items = n.path(field);
    if (!items.isArray() || items.size() > 200) throw invalid();
    var ids = new TreeSet<UUID>();
    for (var item : items) {
      if (!item.isString()) throw invalid();
      try {
        var id = UUID.fromString(item.asString());
        if (!id.toString().equalsIgnoreCase(item.asString()) || !ids.add(id)) throw invalid();
      } catch (IllegalArgumentException e) {
        throw invalid();
      }
    }
    return ids;
  }

  private Map<String, Object> pack(UUID id, boolean lock) {
    return db.row(
        """
        SELECT p.id,p.install_scope,p.install_requestable,p.install_revision,p.install_requires_read,p.archived,
          to_json(p.install_members) AS members,to_json(p.install_groups) AS groups
        FROM resource.catalog_package p WHERE p.tenant_id=:tenant AND p.id=:p AND p.kind IN ('plugin','skill')
        """
            + (lock ? " FOR UPDATE" : ""),
        db.args("p", id));
  }

  private ObjectNode policyJson(Map<String, Object> row) {
    var out =
        JSON.createObjectNode()
            .put("packageId", row.get("id").toString())
            .put("scope", row.get("install_scope").toString())
            .put("requestable", (Boolean) row.get("install_requestable"))
            .put("requiresRead", (Boolean) row.get("install_requires_read"))
            .put("revision", number(row, "install_revision"));
    out.set("groupIds", ResourceWorkflowStore.json(row, "groups"));
    out.set("memberIds", ResourceWorkflowStore.json(row, "members"));
    return out;
  }

  public JsonNode policy(AurigaPrincipal actor, UUID p) {
    access.administrator(actor, MANAGE);
    return tx.read(() -> policyJson(pack(p, false)));
  }

  public JsonNode put(AurigaPrincipal actor, UUID p, ObjectNode body, String key, String etag) {
    access.administrator(actor, MANAGE);
    var scope = text(body, "scope", 16);
    if (!Set.of("tenant", "members", "selected").contains(scope)
        || !body.path("requestable").isBoolean()) throw invalid();
    var groups = ids(body, "groupIds");
    var members = ids(body, "memberIds");
    return catalog.mutate(
        actor,
        MANAGE,
        true,
        "install-policy/" + p,
        key,
        etag,
        body,
        r -> pack(p, true),
        r -> {
          var old = pack(p, true);
          if (Boolean.TRUE.equals(old.get("archived"))) throw conflict();
          ResourceOperations.match(etag, number(old, "install_revision"));
          for (var group : groups) if (!access.groupExists(r.tenant(), group)) throw invalid();
          for (var account : members) access.desktopTarget(r.tenant(), account);
          db.update(
              """
          UPDATE resource.catalog_package SET install_scope=:scope,install_requestable=:canRequest,
            install_groups=CAST(:groups AS uuid[]),install_members=CAST(:members AS uuid[]),
            install_revision=install_revision+1 WHERE tenant_id=:tenant AND id=:p
          """,
              db.args(
                  "p",
                  p,
                  "scope",
                  scope,
                  "canRequest",
                  body.path("requestable").asBoolean(),
                  "groups",
                  array(groups),
                  "members",
                  array(members)));
          operations.recorded(r, "resource.install.policy", p);
          return policyJson(pack(p, false));
        });
  }

  // Evaluate only the returned window, including the most recent request, in a fixed number of
  // queries.
  private List<Map<String, Object>> states(ResourceAccess.Reader reader, List<UUID> packages) {
    return states(reader, packages, null);
  }

  // A pending request reserves the entire package. Decisions about a different release must not
  // be shown as a rejection for the version that this device can install. The effective grant
  // is independent of that history: prefer permanent coverage, then the longest valid expiry.
  private List<Map<String, Object>> states(
      ResourceAccess.Reader reader, List<UUID> packages, UUID selectedVersion) {
    return db.rows(
        "SELECT p.id,p.default_version_id,p.install_requestable,"
            + DIRECT
            + """
      AS direct, effective.approved, effective.expires_at,
      last_request.status,last_request.decision_reason
      FROM resource.catalog_package p
      LEFT JOIN LATERAL (SELECT true AS approved, ir.expires_at
      """
            + coveringGrants("COALESCE(CAST(:selectedVersion AS uuid),p.default_version_id)")
            + """
      ORDER BY ir.expires_at DESC NULLS FIRST LIMIT 1) effective ON true
      LEFT JOIN LATERAL (SELECT q.status,q.decision_reason FROM resource.catalog_install_request q
        WHERE q.tenant_id=p.tenant_id AND q.package_id=p.id AND q.account_id=:installAccount
          AND (q.status='pending' OR COALESCE(q.version_id,p.default_version_id)
            = COALESCE(CAST(:selectedVersion AS uuid),p.default_version_id))
        ORDER BY (q.status='pending') DESC,q.id DESC LIMIT 1) last_request ON true
      WHERE p.tenant_id=:tenant AND p.id IN (:packages)
      """
            + LISTED,
        catalog.args(reader, "packages", packages, "selectedVersion", selectedVersion));
  }

  private ObjectNode state(ResourceAccess.Reader reader, Map<String, Object> row) {
    var result = JSON.createObjectNode();
    if (!reader.desktop()) return result.put("state", "restricted").put("reason", "缺少资源读取权限");
    if (Boolean.TRUE.equals(row.get("direct"))) return result.put("state", "allowed");
    if (Boolean.TRUE.equals(row.get("approved"))) {
      if (row.get("expires_at") instanceof Timestamp expiry)
        result.put("expiresAt", expiry.toInstant().toString());
      return result.put("state", "allowed");
    }
    if (!Boolean.TRUE.equals(row.get("install_requestable")))
      return result.put("state", "restricted");
    if ("pending".equals(row.get("status"))) return result.put("state", "pending");
    if ("rejected".equals(row.get("status")))
      return result.put("state", "rejected").put("reason", row.get("decision_reason").toString());
    return result.put("state", "requestable");
  }

  void decorate(ResourceAccess.Reader reader, JsonNode page) {
    if (page.path("items").isEmpty()) return;
    var rows = new LinkedHashMap<UUID, ObjectNode>();
    for (var item : page.path("items")) rows.put(uuid(item, "id"), (ObjectNode) item);
    for (var row : states(reader, List.copyOf(rows.keySet()))) {
      var item = rows.remove(row.get("id"));
      item.putArray("groupIds");
      item.remove("latestVersion");
      item.set("installAccess", state(reader, row));
    }
    if (!rows.isEmpty()) throw conflict();
  }

  boolean allowsVersion(ResourceAccess.Reader r, UUID p, UUID version) {
    return !db.rows(
            "SELECT p.id FROM resource.catalog_package p JOIN resource.catalog_version v"
                + " ON p.tenant_id=v.tenant_id AND p.id=v.package_id"
                + " WHERE p.tenant_id=:tenant AND p.id=:p AND v.id=:v AND "
                + (r.desktop() ? VERSION_VISIBLE : DIRECT),
            catalog.args(r, "p", p, "v", version))
        .isEmpty();
  }

  void checkVersion(ResourceAccess.Reader r, UUID p, UUID version) {
    if (!allowsVersion(r, p, version)) throw new AurigaException(CommonErrors.NOT_FOUND);
  }

  ObjectNode approvalRequired(ResourceAccess.Reader r, UUID p, UUID candidate, ObjectNode item) {
    var rows = states(r, List.of(p), candidate);
    if (!r.desktop()
        || rows.isEmpty()
        || !Boolean.TRUE.equals(rows.getFirst().get("install_requestable")))
      return item.put("status", "blocked");
    var row = rows.getFirst();
    item.put("status", "approval_required").put("approvalVersionId", candidate.toString());
    if ("pending".equals(row.get("status"))) return item.put("approvalState", "pending");
    if ("rejected".equals(row.get("status")))
      return item.put("approvalState", "rejected")
          .put("approvalReason", row.get("decision_reason").toString());
    return item.put("approvalState", "requestable");
  }

  private Map<String, Object> eligible(ResourceAccess.Reader r, UUID p, UUID version) {
    pack(p, true);
    var state = states(r, List.of(p));
    if (state.isEmpty()) throw new AurigaException(CommonErrors.NOT_FOUND);
    var row = state.getFirst();
    if (!Boolean.TRUE.equals(row.get("install_requestable"))) throw forbidden();
    UUID selected = version == null ? (UUID) row.get("default_version_id") : version;
    var candidate =
        db.row(
            "SELECT * FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:p AND id=:v AND state='published'",
            db.args("p", p, "v", selected));
    if (catalog.revoked(candidate)) throw new AurigaException(CommonErrors.NOT_FOUND);
    if (allowsVersion(r, p, selected)) throw conflict();
    return candidate;
  }

  public JsonNode request(AurigaPrincipal actor, UUID p, ObjectNode body, String key) {
    if (!access.marketViewer(actor).desktop()) throw forbidden();
    var reason = text(body, "reason", 1024);
    return catalog.mutate(
        actor,
        ResourceAccess.READ,
        false,
        "install-request/" + p,
        key,
        "\"0\"",
        body,
        r -> {
          if (!r.desktop()) throw forbidden();
          pack(p, true);
        },
        r -> {
          var selected = eligible(r, p, body.has("versionId") ? uuid(body, "versionId") : null);
          var pending =
              db.rows(
                  "SELECT id,version_id FROM resource.catalog_install_request WHERE tenant_id=:tenant AND package_id=:p AND account_id=:account AND status='pending'",
                  db.args("p", p, "account", r.account()));
          if (!pending.isEmpty()) {
            var pendingVersion = pending.getFirst().get("version_id");
            if (!selected.get("id").equals(pendingVersion)
                && (pendingVersion != null || body.has("versionId"))) throw conflict();
            return view(requestRow((UUID) pending.getFirst().get("id")));
          }
          var id = UuidV7.next();
          db.update(
              """
          INSERT INTO resource.catalog_install_request(id,tenant_id,package_id,account_id,reason,created_at,permissions,version_id)
          SELECT :id,:tenant,:p,:account,:reason,:now,v.manifest->'permissions',v.id
          FROM resource.catalog_version v WHERE v.tenant_id=:tenant AND v.package_id=:p AND v.id=:v
          """,
              db.args(
                  "id",
                  id,
                  "p",
                  p,
                  "v",
                  selected.get("id"),
                  "account",
                  r.account(),
                  "reason",
                  reason,
                  "now",
                  Timestamp.from(clock.instant())));
          operations.recorded(r, "resource.install.request", id, reason);
          return view(requestRow(id));
        });
  }

  private static final String FROM =
      """
    FROM resource.catalog_install_request q JOIN resource.catalog_package p
      ON p.tenant_id=q.tenant_id AND p.id=q.package_id
    LEFT JOIN resource.catalog_version requested
      ON requested.tenant_id=q.tenant_id AND requested.package_id=q.package_id AND requested.id=q.version_id
    WHERE q.tenant_id=:tenant
    """;
  private static final String SELECT =
      "SELECT q.*,p.kind,p.name,requested.version," + EFFECTIVE + " AS effective " + FROM;

  private Map<String, Object> requestRow(UUID id) {
    return db.row(
        SELECT + " AND q.id=:id", db.args("now", Timestamp.from(clock.instant()), "id", id));
  }

  private ObjectNode view(Map<String, Object> row) {
    var account = (UUID) row.get("account_id");
    var result =
        JSON.createObjectNode()
            .put("id", row.get("id").toString())
            .put("packageId", row.get("package_id").toString())
            .put("packageName", row.get("name").toString())
            .put("kind", row.get("kind").toString())
            .put("accountId", account.toString())
            .put(
                "displayName",
                access.displayName((UUID) row.get("tenant_id"), account).orElse(account.toString()))
            .put("status", row.get("effective").toString())
            .put("reason", row.get("reason").toString())
            .put("revision", number(row, "revision"))
            .put("createdAt", ((Timestamp) row.get("created_at")).toInstant().toString());
    if (row.get("version") instanceof String name) result.put("version", name);
    if (row.get("version_id") instanceof UUID version) result.put("versionId", version.toString());
    if (row.get("decision_reason") instanceof String reason) result.put("decisionReason", reason);
    if (row.get("decided_by") instanceof UUID id) result.put("decidedBy", id.toString());
    if (row.get("decided_at") instanceof Timestamp at)
      result.put("decidedAt", at.toInstant().toString());
    if (row.get("expires_at") instanceof Timestamp at)
      result.put("expiresAt", at.toInstant().toString());
    return result;
  }

  public JsonNode requests(AurigaPrincipal actor, String status, UUID p, int limit, String cursor) {
    var r = access.administrator(actor, MANAGE);
    if (limit < 1
        || limit > 200
        || status != null
            && !Set.of("pending", "approved", "rejected", "revoked", "expired").contains(status))
      throw invalid();
    return tx.read(
        () -> {
          var scope = "catalog/install-requests/" + status + "/" + p;
          var pos = cursors.decode(cursor, r, scope, limit);
          var args =
              db.args(
                  "now",
                  Timestamp.from(clock.instant()),
                  "limit",
                  limit + 1,
                  "p",
                  p,
                  "status",
                  status);
          var filter =
              (p == null ? "" : " AND q.package_id=:p")
                  + (status == null ? "" : " AND (" + EFFECTIVE + ")=:status");
          if (pos == null) {
            var end = db.rows("SELECT q.id " + FROM + filter + " ORDER BY q.id DESC LIMIT 1", args);
            pos = cursors.initial(end.isEmpty() ? new UUID(0, 0) : (UUID) end.getFirst().get("id"));
          }
          args.put("ceiling", pos.ceiling());
          args.put("after", pos.after());
          filter += " AND q.id<=:ceiling";
          var result =
              JSON.createObjectNode()
                  .put(
                      "total",
                      number(db.row("SELECT COUNT(*) AS total " + FROM + filter, args), "total"));
          var items = result.putArray("items");
          var rows = db.rows(SELECT + filter + " AND q.id>:after ORDER BY q.id LIMIT :limit", args);
          for (var row : rows.subList(0, Math.min(limit, rows.size()))) items.add(view(row));
          if (rows.size() > limit)
            result.put(
                "nextCursor",
                cursors.encode(
                    r,
                    scope,
                    limit,
                    new ResourceCursor.Position(
                        (UUID) rows.get(limit - 1).get("id"), pos.ceiling(), pos.expires())));
          return result;
        });
  }

  public JsonNode decide(AurigaPrincipal actor, UUID id, ObjectNode body, String key, String etag) {
    access.administrator(actor, MANAGE);
    String decision = text(body, "decision", 16), reason = text(body, "reason", 1024);
    String status =
        switch (decision) {
          case "approve" -> "approved";
          case "reject" -> "rejected";
          case "revoke" -> "revoked";
          default -> throw invalid();
        };
    if (body.has("expiresAt") && !decision.equals("approve")) throw invalid();
    final Instant expiry;
    try {
      expiry = body.has("expiresAt") ? Instant.parse(text(body, "expiresAt", 48)) : null;
    } catch (DateTimeException e) {
      throw invalid();
    }
    return catalog.mutate(
        actor,
        MANAGE,
        true,
        "install-decision/" + id,
        key,
        etag,
        body,
        r -> {
          var row = requestRow(id);
          pack((UUID) row.get("package_id"), true);
        },
        r -> {
          var row = requestRow(id);
          UUID p = (UUID) row.get("package_id"), account = (UUID) row.get("account_id");
          if (account.equals(r.account())) throw forbidden();
          ResourceOperations.match(etag, number(row, "revision"));
          if (!(decision.equals("revoke") ? "approved" : "pending").equals(row.get("effective")))
            throw conflict();
          var now = clock.instant();
          if (expiry != null
              && (!expiry.isAfter(now) || expiry.isAfter(Instant.parse("9999-12-31T23:59:59Z"))))
            throw invalid();
          if (decision.equals("approve")) {
            var selected =
                eligible(
                    access.desktopTarget(r.tenant(), account), p, (UUID) row.get("version_id"));
            if (db.rows(
                    """
              SELECT 1 FROM resource.catalog_package p JOIN resource.catalog_version v
                ON p.tenant_id=v.tenant_id AND v.package_id=p.id AND v.id=:v
              WHERE p.tenant_id=:tenant AND p.id=:p AND CAST(:permissions AS jsonb) @> (v.manifest->'permissions')
              """,
                    db.args(
                        "p",
                        p,
                        "v",
                        selected.get("id"),
                        "permissions",
                        row.get("permissions").toString()))
                .isEmpty()) throw conflict();
          }
          db.update(
              """
          UPDATE resource.catalog_install_request SET status=:status,decided_at=:now,decided_by=:actor,
            decision_reason=:reason,expires_at=:expiry,revision=revision+1 WHERE tenant_id=:tenant AND id=:id
          """,
              db.args(
                  "status",
                  status,
                  "now",
                  Timestamp.from(now),
                  "actor",
                  r.account(),
                  "reason",
                  reason,
                  "expiry",
                  expiry == null ? null : Timestamp.from(expiry),
                  "id",
                  id));
          operations.recorded(r, "resource.install." + decision, id, reason);
          return view(requestRow(id));
        });
  }
}
