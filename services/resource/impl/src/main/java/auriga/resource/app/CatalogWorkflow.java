package auriga.resource.app;

import static auriga.resource.persistence.ResourceWorkflowStore.json;
import static auriga.resource.persistence.ResourceWorkflowStore.number;
import static auriga.resource.web.ResourceBody.*;

import auriga.common.error.*;
import auriga.common.events.EventPublisher;
import auriga.common.persistence.UuidV7;
import auriga.common.security.AurigaPrincipal;
import auriga.common.security.PrincipalType;
import auriga.resource.archive.PluginArchiveValidator;
import auriga.resource.archive.SkillArchiveValidator;
import auriga.resource.objectstore.ObjectStore;
import auriga.resource.persistence.*;
import java.io.*;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import java.util.function.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Separate catalog storage/workflow: legacy plugin IDs never resolve through this service. */
public final class CatalogWorkflow {
  private final ResourceStore tx;
  private final ResourceWorkflowStore db;
  private final ResourceAccess access;
  private final ResourceOperations operations;
  private final Supplier<ObjectStore> objects;
  private final Supplier<ResourceSigning> signing;
  private final BooleanSupplier writes;
  private final ResourceCursor cursors;
  private final EventPublisher events;
  private final Clock clock;

  public CatalogWorkflow(
      ResourceStore tx,
      ResourceWorkflowStore db,
      ResourceAccess access,
      ResourceOperations operations,
      Supplier<ObjectStore> objects,
      Supplier<ResourceSigning> signing,
      BooleanSupplier writes,
      ResourceCursor cursors,
      EventPublisher events,
      Clock clock) {
    this.tx = tx;
    this.db = db;
    this.access = access;
    this.operations = operations;
    this.objects = objects;
    this.signing = signing;
    this.writes = writes;
    this.cursors = cursors;
    this.events = events;
    this.clock = clock;
  }

  JsonNode mutate(
      AurigaPrincipal a,
      String permission,
      boolean admin,
      String op,
      String key,
      String etag,
      ObjectNode body,
      Consumer<ResourceAccess.Reader> guard,
      Function<ResourceAccess.Reader, JsonNode> action) {
    return mutate(a, permission, admin, op, key, etag, body, guard, action, true);
  }

  JsonNode mutate(
      AurigaPrincipal a,
      String permission,
      boolean admin,
      String op,
      String key,
      String etag,
      ObjectNode body,
      Consumer<ResourceAccess.Reader> guard,
      Function<ResourceAccess.Reader, JsonNode> action,
      boolean replayResponse) {
    if (!writes.getAsBoolean()) throw new AurigaException(CommonErrors.UNAVAILABLE);
    if (etag == null || key == null) throw invalid();
    if (admin) {
      return operations.operation(
          a,
          "catalog/" + op,
          key,
          body,
          etag,
          guard,
          action,
          replayResponse,
          () -> access.catalogAdministrator(a, permission));
    }
    if (ResourceAccess.READ.equals(permission))
      return operations.operation(
          a,
          "catalog/" + op,
          key,
          body,
          etag,
          guard,
          action,
          replayResponse,
          () -> access.catalogMember(a));
    return operations.operation(
        a, permission, false, "catalog/" + op, key, body, etag, guard, action, replayResponse);
  }

  public void requireAdminAccess(AurigaPrincipal actor, String permission) {
    access.catalogAdministrator(actor, permission);
  }

  public void requireAdminAnyAccess(AurigaPrincipal actor, String... permissions) {
    access.catalogAdministratorAny(actor, permissions);
  }

  public void requireSubmissionAccess(AurigaPrincipal actor, String permission, boolean stepUp) {
    access.catalogWriter(actor, permission, clock.instant(), stepUp);
  }

  private JsonNode mutateSubmission(
      AurigaPrincipal actor,
      String permission,
      boolean stepUp,
      String op,
      String key,
      String etag,
      ObjectNode body,
      Consumer<ResourceAccess.Reader> guard,
      Function<ResourceAccess.Reader, JsonNode> action) {
    if (!writes.getAsBoolean()) throw new AurigaException(CommonErrors.UNAVAILABLE);
    if (etag == null || key == null) throw invalid();
    return operations.operation(
        actor,
        "catalog/" + op,
        key,
        body,
        etag,
        guard,
        action,
        true,
        () -> access.catalogWriter(actor, permission, clock.instant(), stepUp));
  }

  private static void match(String etag, long rev) {
    ResourceOperations.match(etag, rev);
  }

  private static AurigaException missing() {
    return new AurigaException(CommonErrors.NOT_FOUND);
  }

  private static AurigaException forbidden() {
    return new AurigaException(CommonErrors.FORBIDDEN);
  }

  private static AurigaException conflict() {
    return new AurigaException(CommonErrors.CONFLICT);
  }

  public CatalogInstallAccess installAccess() {
    return new CatalogInstallAccess(access, tx, db, operations, this, clock, cursors);
  }

  String visible(ResourceAccess.Reader r) {
    if (r.governance()) return "";
    if (r.authorMetadata())
      return r.desktop()
          ? " AND (p.owner_id=:installAccount OR " + CatalogInstallAccess.PACKAGE_VISIBLE + ")"
          : " AND p.owner_id=:installAccount";
    if (r.desktop()) return CatalogInstallAccess.VISIBLE;
    return " AND (p.visibility='tenant' OR (p.visibility='members' AND NOT :external) OR (p.visibility='groups' AND p.group_ids && CAST(:groups AS uuid[])))";
  }

  // Unpublished uploads are private to their owner, not a tenant-wide catalog entry.
  // Released packages remain discoverable under the existing visibility policy.
  private String discoverable() {
    return " AND (p.owner_id=:account OR EXISTS (SELECT 1 FROM resource.catalog_version released"
        + " WHERE released.tenant_id=p.tenant_id AND released.package_id=p.id"
        + " AND (released.state IN ('published','deprecated')"
        + " OR (released.state='withdrawn' AND released.release_sequence IS NOT NULL))))";
  }

  Map<String, Object> args(ResourceAccess.Reader r, Object... pairs) {
    var a = db.args(pairs);
    a.put("external", r.external());
    a.put("limited", r.limited());
    a.put("installAccount", r.account());
    a.put("accessNow", Timestamp.from(clock.instant()));
    a.put("groups", "{" + String.join(",", r.groups().stream().map(UUID::toString).toList()) + "}");
    return a;
  }

  Map<String, Object> pkg(ResourceAccess.Reader r, UUID p, boolean own) {
    return pkg(r, p, own, true);
  }

  Map<String, Object> pkg(ResourceAccess.Reader r, UUID p, boolean own, boolean lock) {
    var row =
        db.row(
            "SELECT p.* FROM resource.catalog_package p WHERE p.tenant_id=:tenant AND p.id=:p"
                + visible(r)
                + (lock ? " FOR UPDATE" : ""),
            args(r, "p", p));
    if (own && !r.account().equals(row.get("owner_id"))) throw forbidden();
    return row;
  }

  Map<String, Object> ver(ResourceAccess.Reader r, UUID p, UUID v, boolean admin) {
    return ver(r, p, v, admin, true);
  }

  Map<String, Object> ver(ResourceAccess.Reader r, UUID p, UUID v, boolean admin, boolean lock) {
    pkg(r, p, false, lock);
    var row =
        db.row(
            "SELECT * FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:p AND id=:v"
                + (lock ? " FOR UPDATE" : ""),
            db.args("p", p, "v", v));
    boolean publishedOrWithdrawnRelease =
        List.of("published", "deprecated").contains(row.get("state"))
            || ("withdrawn".equals(row.get("state")) && row.get("release_sequence") != null);
    if (!admin && !r.account().equals(row.get("author_id")) && !publishedOrWithdrawnRelease)
      throw missing();
    return row;
  }

  private ObjectNode packageJson(Map<String, Object> p) {
    var n = JSON.createObjectNode();
    for (String k : List.of("id", "name", "kind")) n.put(k, p.get(k).toString());
    n.put("tenantId", p.get("tenant_id").toString())
        .put("ownerId", p.get("owner_id").toString())
        .put("visibility", p.get("visibility").toString())
        .put("enabled", (Boolean) p.get("enabled"))
        .put("archived", Boolean.TRUE.equals(p.get("archived")))
        .put("revision", number(p, "revision"))
        .put("createdAt", instant(p.get("created_at")).toString());
    if (p.get("archived_at") == null) n.putNull("archivedAt");
    else n.put("archivedAt", instant(p.get("archived_at")).toString());
    if (p.get("default_version_id") == null) n.putNull("defaultVersionId");
    else n.put("defaultVersionId", p.get("default_version_id").toString());
    var groups = n.putArray("groupIds");
    try {
      for (Object g : (Object[]) ((java.sql.Array) p.get("group_ids")).getArray())
        groups.add(g.toString());
    } catch (java.sql.SQLException e) {
      throw new IllegalStateException(e);
    }
    return n;
  }

  private Map<Object, Map<String, Object>> marketReleases(
      ResourceAccess.Reader reader, List<Map<String, Object>> packages, boolean includeLatest) {
    var byPackage = new HashMap<Object, Map<String, Object>>();
    if (packages.isEmpty()) return byPackage;
    for (var row :
        db.rows(
            """
            WITH latest AS (
              SELECT DISTINCT ON (v.package_id)
                     v.package_id, v.id, v.version, v.state, v.created_at, v.manifest, v.author_id,
                     v.market_author_name, v.market_author_department
              FROM resource.catalog_version v
              WHERE :includeLatest AND v.tenant_id=:tenant AND v.package_id IN (:packages)
                AND (v.author_id=:account OR v.state IN ('published','deprecated')
                     OR (v.state='withdrawn' AND v.release_sequence IS NOT NULL))
              ORDER BY v.package_id, v.id DESC
            )
            SELECT p.id AS package_id,
                   dv.version AS published_version,
                   coalesce(dv.manifest, latest.manifest) AS shown_manifest,
                   dv.author_id AS release_author_id,
                   dv.market_author_name AS release_author_name,
                   dv.market_author_department AS release_author_department,
                   dv.market_published_at AS release_published_at,
                   CASE WHEN jsonb_typeof(dv.envelope#>'{statement,issuedAt}') = 'string'
                     THEN dv.envelope#>>'{statement,issuedAt}' END AS release_issued_at,
                   s.account_id IS NOT NULL AS starred,
                   mc.installation_count, mc.star_count, mc.download_count,
                   latest.id AS latest_id, latest.version AS latest_version,
                   latest.state AS latest_state, latest.created_at AS latest_created_at,
                   latest.manifest AS latest_manifest, latest.author_id AS latest_author_id,
                   latest.market_author_name AS latest_author_name,
                   latest.market_author_department AS latest_author_department
            FROM resource.catalog_package p
            LEFT JOIN resource.catalog_version dv
              ON p.enabled AND dv.tenant_id=p.tenant_id AND dv.package_id=p.id
              AND dv.id=p.default_version_id AND dv.state='published'
            LEFT JOIN resource.catalog_plugin_star s
              ON p.kind IN ('plugin','skill') AND NOT p.archived AND dv.id IS NOT NULL
              AND s.tenant_id=p.tenant_id AND s.package_id=p.id AND s.account_id=:account
            JOIN resource.catalog_market_count mc ON mc.tenant_id=p.tenant_id AND mc.package_id=p.id
            LEFT JOIN latest ON latest.package_id=p.id
            WHERE p.tenant_id=:tenant AND p.id IN (:packages)
            """,
            db.args(
                "packages",
                packages.stream().map(pack -> pack.get("id")).toList(),
                "account",
                reader.account(),
                "includeLatest",
                includeLatest))) {
      byPackage.put(row.get("package_id"), row);
    }
    return byPackage;
  }

  private String resolveDisplayName(
      ResourceAccess.Reader reader, Object storedName, Object accountId) {
    if (storedName instanceof String name && !name.isBlank()) return name;
    if (reader != null && accountId instanceof UUID account)
      return access.displayName(reader.tenant(), account).orElse(null);
    return null;
  }

  /** Prefer signed bilingual fields; fall back to a single string for older drafts. */
  private static void putBilingual(
      ObjectNode target, String field, JsonNode value, String fallback) {
    var out = target.putObject(field);
    if (value != null && value.isObject()) {
      String en = value.path("en").asString("").trim();
      String zh = value.path("zh-CN").asString("").trim();
      if (!en.isBlank() || !zh.isBlank()) {
        String seed = !en.isBlank() ? en : !zh.isBlank() ? zh : (fallback == null ? "" : fallback);
        out.put("en", !en.isBlank() ? en : seed);
        out.put("zh-CN", !zh.isBlank() ? zh : seed);
        return;
      }
    }
    String text =
        value != null && value.isTextual() && !value.asString().isBlank()
            ? value.asString()
            : fallback;
    if (text == null || text.isBlank()) text = fallback == null ? "" : fallback;
    out.put("en", text);
    out.put("zh-CN", text);
  }

  private CatalogTaxonomy taxonomy() {
    return new CatalogTaxonomy(db, this, operations);
  }

  public JsonNode taxonomy(AurigaPrincipal actor) {
    var reader =
        access.catalogAdministratorAny(
            actor, "resource.versions.publish", "resource.versions.review");
    return tx.read(() -> taxonomy().snapshot(reader));
  }

  public JsonNode updateTaxonomy(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    // Store a small idempotency receipt only. Always rebuild the visible snapshot under current
    // ACLs.
    mutate(
        actor,
        "resource.versions.publish",
        true,
        "taxonomy",
        key,
        etag,
        body,
        r -> CatalogTaxonomy.lock(db),
        r -> {
          taxonomy().update(r, body, etag);
          return JSON.createObjectNode().put("completed", true);
        });
    return taxonomy(actor);
  }

  private ObjectNode marketPackage(
      ResourceAccess.Reader reader,
      Map<String, Object> pack,
      Map<String, Object> data,
      boolean includeDownloadCount,
      CatalogVocabulary vocabulary,
      boolean includeCategories) {
    var result = packageJson(pack);
    if (reader.desktop()) result.putArray("groupIds");
    if (data.get("latest_id") != null) {
      var manifest = json(data, "latest_manifest");
      var summary =
          result
              .putObject("latestVersion")
              .put("versionId", data.get("latest_id").toString())
              .put("version", data.get("latest_version").toString())
              .put("state", data.get("latest_state").toString())
              .put("createdAt", instant(data.get("latest_created_at")).toString());
      putBilingual(
          summary, "displayName", manifest.path("displayName"), manifest.path("name").asString());
      putBilingual(
          summary, "description", manifest.path("description"), manifest.path("name").asString());
      String authorName =
          resolveDisplayName(reader, data.get("latest_author_name"), data.get("latest_author_id"));
      if (authorName != null) summary.put("authorName", authorName);
      if (data.get("latest_author_department") instanceof String department
          && !department.isBlank()) summary.put("authorDepartment", department);
      if (data.get("published_version") instanceof String version)
        summary.put("publishedVersion", version);
    }
    var manifest = json(data, "shown_manifest");
    vocabulary.decorate(result, json(pack, "category_ids"), manifest, includeCategories);
    if (!hasMarketRelease(pack, data)) return result;
    String range =
        manifest.path("kind").asString().equals("plugin")
            ? manifest.path("plugin").path("dshVersionRange").asString()
            : manifest.path("skill").path("dshVersionRange").asString();
    var market =
        result
            .putObject("market")
            .put("authorId", data.get("release_author_id").toString())
            .put("version", data.get("published_version").toString())
            .put("dshVersionRange", range)
            .put("installationCount", number(data, "installation_count"))
            .put("starCount", number(data, "star_count"))
            .put("starred", Boolean.TRUE.equals(data.get("starred")));
    if (includeDownloadCount) market.put("downloadCount", number(data, "download_count"));
    String os = manifest.path("artifacts").path(0).path("os").asString();
    if (os.equals("windows") || os.equals("linux")) market.put("os", os);
    putBilingual(
        market, "displayName", manifest.path("displayName"), manifest.path("name").asString());
    putBilingual(
        market, "description", manifest.path("description"), manifest.path("name").asString());
    var tags = market.putArray("tags");
    manifest.path("plugin").path("tags").forEach(tags::add);
    if (data.get("release_author_name") instanceof String name && !name.isBlank())
      market.put("authorName", name);
    if (data.get("release_author_department") instanceof String department && !department.isBlank())
      market.put("authorDepartment", department);
    if (data.get("release_published_at") != null)
      market.put("publishedAt", instant(data.get("release_published_at")).toString());
    else if (data.get("release_issued_at") instanceof String issuedAt)
      market.put("publishedAt", issuedAt);
    return result;
  }

  private static boolean hasMarketRelease(Map<String, Object> pack, Map<String, Object> data) {
    return Set.of("plugin", "skill").contains(pack.get("kind"))
        && !Boolean.TRUE.equals(pack.get("archived"))
        && data.get("published_version") != null;
  }

  public JsonNode star(AurigaPrincipal actor, UUID id, ObjectNode body, String key) {
    if (!writes.getAsBoolean()) throw new AurigaException(CommonErrors.UNAVAILABLE);
    if (!body.path("starred").isBoolean()) throw invalid();
    boolean starred = body.path("starred").asBoolean();
    return operations.operation(
        actor,
        ResourceAccess.READ,
        false,
        "catalog/star/" + id,
        key,
        body,
        null,
        reader -> {
          var pack = pkg(reader, id, false);
          if (!hasMarketRelease(pack, marketReleases(reader, List.of(pack), false).get(id)))
            throw missing();
        },
        reader -> {
          var args = db.args("pkg", id, "account", reader.account());
          if (starred)
            db.update(
                """
            INSERT INTO resource.catalog_plugin_star(tenant_id,package_id,account_id)
            VALUES(:tenant,:pkg,:account) ON CONFLICT DO NOTHING
            """,
                args);
          else
            db.update(
                """
            DELETE FROM resource.catalog_plugin_star
            WHERE tenant_id=:tenant AND package_id=:pkg AND account_id=:account
            """,
                args);
          var count =
              db.row(
                  """
          SELECT star_count FROM resource.catalog_market_count
          WHERE tenant_id=:tenant AND package_id=:pkg
          """,
                  args);
          return JSON.createObjectNode()
              .put("starred", starred)
              .put("starCount", number(count, "star_count"));
        });
  }

  private static Instant instant(Object t) {
    return t instanceof Timestamp x ? x.toInstant() : ((OffsetDateTime) t).toInstant();
  }

  ObjectNode versionJson(Map<String, Object> v) {
    return versionJson(null, v, true);
  }

  ObjectNode versionJson(ResourceAccess.Reader r, Map<String, Object> v) {
    return versionJson(r, v, true);
  }

  ObjectNode versionJson(ResourceAccess.Reader r, Map<String, Object> v, boolean extended) {
    var n = JSON.createObjectNode();
    for (String k : List.of("id", "version", "digest", "state")) n.put(k, v.get(k).toString());
    n.put("packageId", v.get("package_id").toString())
        .put("kind", json(v, "manifest").path("kind").asString())
        .put("revision", number(v, "revision"))
        .put("createdAt", instant(v.get("created_at")).toString());
    if (extended) {
      n.put("authorId", v.get("author_id").toString());
      String authorName = resolveDisplayName(r, v.get("market_author_name"), v.get("author_id"));
      if (authorName != null) n.put("authorName", authorName);
      if (v.get("market_author_department") instanceof String department && !department.isBlank())
        n.put("authorDepartment", department);
      if (v.get("change_notes") instanceof String changeNotes && !changeNotes.isBlank())
        n.put("changeNotes", changeNotes);
    }
    n.set("manifest", json(v, "manifest"));
    if (extended && v.get("cleanup_state") != null) n.put("filesRetired", true);
    if (v.get("review_id") != null) n.put("reviewId", v.get("review_id").toString());
    n.set(
        "risk",
        JSON.createObjectNode()
            .put("minimumLevel", v.get("minimum_risk").toString())
            .put("level", v.get("risk").toString())
            .put("requiredReviewers", v.get("risk").equals("r1") ? 1 : 2)
            .put("requiredSecurityReviewers", v.get("risk").equals("r1") ? 0 : 1));
    n.put(
        "manifestDownloadPath", base((UUID) v.get("package_id"), (UUID) v.get("id")) + "/manifest");
    if (v.get("release_sequence") != null) n.put("releaseSequence", number(v, "release_sequence"));
    if (v.get("envelope") != null) n.set("resourceEnvelope", json(v, "envelope"));
    return n;
  }

  static String base(UUID p, UUID v) {
    return "/api/resource/v1/catalog/packages/" + p + "/versions/" + v;
  }

  void assignmentRecorded(ResourceAccess.Reader reader, UUID id) {
    operations.recorded(reader, "resource.distribution.request", id);
  }

  public JsonNode create(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    String name = text(body, "name", 64),
        kind = text(body, "kind", 16),
        visibility = text(body, "visibility", 16);
    if (!name.matches("[a-z0-9]+(?:-[a-z0-9]+)*")
        || !Set.of("plugin", "skill").contains(kind)
        || !Set.of("tenant", "members", "groups").contains(visibility)) throw invalid();
    var groups = new TreeSet<UUID>();
    if (body.has("groupIds")) {
      if (!body.path("groupIds").isArray() || body.path("groupIds").size() > 200) throw invalid();
      for (var g : body.path("groupIds")) {
        if (!g.isString()) throw invalid();
        try {
          if (!groups.add(UUID.fromString(g.asString()))) throw invalid();
        } catch (IllegalArgumentException e) {
          throw invalid();
        }
      }
    }
    return mutateSubmission(
        actor,
        ResourceAccess.UPLOAD,
        false,
        "create",
        key,
        etag,
        body,
        r -> {
          if (visibility.equals("members") && r.external()) throw forbidden();
          if (visibility.equals("groups") != !groups.isEmpty()) throw invalid();
          if (!r.groups().containsAll(groups)) throw forbidden();
          for (UUID g : groups) if (!access.groupExists(r.tenant(), g)) throw invalid();
        },
        r -> {
          if (!etag.equals("\"0\"")) throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
          UUID id = UuidV7.next();
          db.update(
              "INSERT INTO resource.catalog_package(id,tenant_id,owner_id,name,kind,visibility,group_ids,created_at) VALUES(:id,:tenant,:owner,:name,:kind,:visibility,CAST(:groups AS uuid[]),:now)",
              db.args(
                  "id",
                  id,
                  "owner",
                  r.account(),
                  "name",
                  name,
                  "kind",
                  kind,
                  "visibility",
                  visibility,
                  "groups",
                  "{" + String.join(",", groups.stream().map(UUID::toString).toList()) + "}",
                  "now",
                  Timestamp.from(clock.instant())));
          operations.recorded(r, "resource.package.create", id);
          return packageJson(pkg(r, id, true));
        });
  }

  private Map<String, Object> ownedSubmissionPackage(ResourceAccess.Reader reader, UUID id) {
    var pack = pkg(reader, id, true);
    if (!Set.of("skill", "plugin").contains(pack.get("kind"))) throw forbidden();
    return pack;
  }

  public JsonNode packageDetail(AurigaPrincipal actor, UUID id) {
    return packageDetail(actor, id, false);
  }

  public JsonNode packageDetail(AurigaPrincipal actor, UUID id, boolean includeDownloadCount) {
    if (actor.type() == PrincipalType.DEVICE) {
      ResourceAccess.Reader reader;
      try {
        reader = access.catalogMetadata(actor);
      } catch (AurigaException failure) {
        if (!failure.errorCode().equals(CommonErrors.FORBIDDEN)) throw failure;
        var contributor = access.desktopContributor(actor);
        return tx.write(() -> packageJson(ownedSubmissionPackage(contributor, id)));
      }
      return tx.write(() -> visibleMarketPackage(reader, id, includeDownloadCount));
    }
    var reader = access.catalogMetadata(actor);
    return tx.write(() -> visibleMarketPackage(reader, id, includeDownloadCount));
  }

  public JsonNode governancePackage(AurigaPrincipal actor, UUID p) {
    var r =
        access.catalogAdministratorAny(
            actor, "resource.versions.publish", "resource.versions.review");
    return tx.read(() -> packageJson(pkg(r, p, false, false)));
  }

  public JsonNode governanceVersion(AurigaPrincipal actor, UUID p, UUID v) {
    var r =
        access.catalogAdministratorAny(
            actor, "resource.versions.publish", "resource.versions.review");
    return tx.read(() -> versionJson(r, ver(r, p, v, true, false), true));
  }

  // Version responses contain the full manifest. Package governance alone cannot grant content.
  private boolean versionGate(AurigaPrincipal actor, ResourceAccess.Reader r) {
    if (r.governance()) access.member(actor);
    return r.desktop() || (!access.trustedCloud(actor, null) && !access.reviewContent(actor));
  }

  public JsonNode detail(AurigaPrincipal actor, UUID p, UUID v, boolean admin) {
    var r =
        admin
            ? access.catalogAdministrator(actor, "resource.versions.review")
            : access.catalogMetadata(actor);
    return tx.write(
        () -> {
          if (v == null) return visibleMarketPackage(r, p, false);
          var row = ver(r, p, v, admin);
          if (!admin && versionGate(actor, r) && !r.account().equals(row.get("author_id")))
            installAccess().checkVersion(r, p, v);
          var result = versionJson(r, row, true);
          if (!admin
              && actor.type() == PrincipalType.USER
              && actor.isAdminContext()
              && !access.trustedCloud(actor, null)
              && r.account().equals(row.get("author_id"))
              && "rejected".equals(row.get("state"))
              && row.get("review_id") != null) {
            // ver() locks the tenant-scoped version. Only project the current rejection,
            // never the review object, other votes, or reviewer identities.
            var decisions =
                db.rows(
                    """
                    SELECT d.reason
                    FROM resource.catalog_review cr
                    JOIN resource.catalog_decision d
                      ON d.tenant_id=cr.tenant_id AND d.review_id=cr.id
                     AND d.version_revision=cr.version_revision AND d.digest=cr.digest
                    WHERE cr.tenant_id=:tenant AND cr.id=:review
                      AND cr.package_id=:p AND cr.version_id=:v
                      AND cr.version_revision=:rev AND cr.digest=:digest
                      AND cr.status='rejected' AND d.decision='reject'
                    LIMIT 2
                    """,
                    db.args(
                        "review", row.get("review_id"),
                        "p", p,
                        "v", v,
                        "rev", number(row, "revision"),
                        "digest", row.get("digest")));
            if (decisions.size() == 1
                && decisions.getFirst().get("reason") instanceof String reason
                && !reason.isBlank()) result.put("authorRejectionReason", reason);
          }
          return result;
        });
  }

  private ObjectNode visibleMarketPackage(
      ResourceAccess.Reader reader, UUID id, boolean includeDownloadCount) {
    var pack = discoverablePackage(reader, id, true);
    var release = marketReleases(reader, List.of(pack), true).get(id);
    var result =
        marketPackage(reader, pack, release, includeDownloadCount, taxonomy().vocabulary, false);
    var manifest = json(release, "shown_manifest");
    if (manifest.has("usage")) result.set("usage", manifest.path("usage"));
    return result;
  }

  Map<String, Object> discoverablePackage(ResourceAccess.Reader reader, UUID id, boolean lock) {
    var pack = pkg(reader, id, false, lock);
    if (!reader.account().equals(pack.get("owner_id"))
        && db.rows(
                "SELECT p.id FROM resource.catalog_package p WHERE p.tenant_id=:tenant AND p.id=:p"
                    + discoverable(),
                args(reader, "p", id, "account", reader.account()))
            .isEmpty()) throw missing();
    return pack;
  }

  public JsonNode list(
      AurigaPrincipal actor, UUID p, String kind, int limit, String cursor, String phase) {
    return list(actor, p, kind, limit, cursor, phase, null, null, null, false);
  }

  public JsonNode list(
      AurigaPrincipal actor,
      UUID p,
      String kind,
      int limit,
      String cursor,
      String phase,
      Integer page,
      String search,
      String sort) {
    return list(actor, p, kind, limit, cursor, phase, page, search, sort, false);
  }

  public JsonNode list(
      AurigaPrincipal actor,
      UUID p,
      String kind,
      int limit,
      String cursor,
      String phase,
      Integer page,
      String search,
      String sort,
      boolean includeArchived) {
    return list(actor, p, kind, limit, cursor, phase, page, search, sort, includeArchived, null);
  }

  public JsonNode list(
      AurigaPrincipal actor,
      UUID p,
      String kind,
      int limit,
      String cursor,
      String phase,
      Integer page,
      String search,
      String sort,
      boolean includeArchived,
      String tag) {
    return list(
        actor, p, kind, limit, cursor, phase, page, search, sort, includeArchived, tag, null);
  }

  public JsonNode list(
      AurigaPrincipal actor,
      UUID p,
      String kind,
      int limit,
      String cursor,
      String phase,
      Integer page,
      String search,
      String sort,
      boolean includeArchived,
      String tag,
      String tagLocale) {
    return list(
        actor,
        p,
        kind,
        limit,
        cursor,
        phase,
        page,
        search,
        sort,
        includeArchived,
        tag,
        tagLocale,
        false);
  }

  public JsonNode list(
      AurigaPrincipal actor,
      UUID p,
      String kind,
      int limit,
      String cursor,
      String phase,
      Integer page,
      String search,
      String sort,
      boolean includeArchived,
      String tag,
      String tagLocale,
      boolean includeDownloadCount) {
    return list(
        actor,
        p,
        kind,
        limit,
        cursor,
        phase,
        page,
        search,
        sort,
        includeArchived,
        tag,
        tagLocale,
        includeDownloadCount,
        null,
        false);
  }

  public JsonNode list(
      AurigaPrincipal actor,
      UUID p,
      String kind,
      int limit,
      String cursor,
      String phase,
      Integer page,
      String search,
      String sort,
      boolean includeArchived,
      String tag,
      String tagLocale,
      boolean includeDownloadCount,
      String category,
      boolean includeCategories) {
    return list(
        actor,
        p,
        kind,
        limit,
        cursor,
        phase,
        page,
        search,
        sort,
        includeArchived,
        tag,
        tagLocale,
        includeDownloadCount,
        category,
        includeCategories,
        false);
  }

  public JsonNode list(
      AurigaPrincipal actor,
      UUID p,
      String kind,
      int limit,
      String cursor,
      String phase,
      Integer page,
      String search,
      String sort,
      boolean includeArchived,
      String tag,
      String tagLocale,
      boolean includeDownloadCount,
      String category,
      boolean includeCategories,
      boolean includeInstallAccess) {
    if (includeInstallAccess
        && (p != null || phase != null || includeArchived || "tool".equals(kind))) throw invalid();
    if (category != null && !CatalogVocabulary.validId(category)) throw invalid();
    if (tagLocale != null && (tag == null || !Set.of("en", "zh-CN").contains(tagLocale)))
      throw invalid();
    if (limit < 1
        || limit > 200
        || kind != null && !Set.of("plugin", "skill", "tool").contains(kind)) throw invalid();
    boolean hasMarketQuery =
        (search != null && !search.isBlank())
            || (sort != null && !sort.isBlank())
            || tag != null
            || category != null;
    if (page == null && hasMarketQuery && cursor == null && p == null && phase == null) {
      page = 1;
    }
    if (page != null) {
      if (cursor != null || p != null || phase != null) throw invalid();
      if (page < 1
          || (search != null && search.length() > 200)
          || (tag != null && (tag.isBlank() || tag.length() > 200))
          || (sort != null
              && !sort.isBlank()
              && !Set.of("publishedAt", "installationCount", "downloadCount", "starCount", "name")
                  .contains(sort))) throw invalid();
    } else if (hasMarketQuery) throw invalid();
    final Integer effectivePage = page;
    var r =
        includeInstallAccess
            ? access.marketViewer(actor)
            : phase == null
                ? access.catalogMetadata(actor)
                : access.catalogAdministrator(
                    actor,
                    phase.equals("review")
                        ? "resource.versions.review"
                        : "resource.versions.publish");
    if (effectivePage != null)
      return tx.read(
          () ->
              listPage(
                  r,
                  kind,
                  limit,
                  effectivePage,
                  search,
                  sort,
                  includeArchived,
                  tag,
                  tagLocale,
                  includeDownloadCount,
                  category,
                  includeCategories || category != null,
                  includeInstallAccess));
    Supplier<JsonNode> keyset =
        () -> {
          if (p != null) pkg(r, p, false);
          String scope =
              (includeInstallAccess ? "desktop-catalog/" : "catalog/")
                  + p
                  + "/"
                  + kind
                  + "/"
                  + phase
                  + (includeArchived ? "/archived" : "");
          String from =
              p == null && phase == null
                  ? "resource.catalog_package p"
                  : "resource.catalog_package p JOIN resource.catalog_version v ON v.tenant_id=p.tenant_id AND v.package_id=p.id";
          String id = p == null && phase == null ? "p.id" : "v.id";
          String where =
              " WHERE p.tenant_id=:tenant"
                  + (includeInstallAccess ? CatalogInstallAccess.LISTED : visible(r))
                  + (kind == null ? "" : " AND p.kind=:kind")
                  + (p == null ? "" : " AND p.id=:p");
          if (p == null && phase == null) {
            where += discoverable();
            if (!includeArchived) where += " AND NOT p.archived";
          }
          if (phase != null)
            where +=
                phase.equals("review")
                    ? " AND v.state IN ('pending_review','approved')"
                    : " AND v.state IN ('approved','published','deprecated','withdrawn')";
          else if (p != null)
            where +=
                " AND (v.author_id=:account OR v.state IN ('published','deprecated') OR (v.state='withdrawn' AND v.release_sequence IS NOT NULL))";
          if (phase == null && p != null && versionGate(actor, r))
            where +=
                " AND (v.author_id=:account OR "
                    + (r.desktop()
                        ? CatalogInstallAccess.VERSION_VISIBLE
                        : CatalogInstallAccess.DIRECT)
                    + ")";
          var a = args(r, "p", p, "kind", kind, "account", r.account(), "limit", limit + 1);
          var pos = cursors.decode(cursor, r, scope, limit);
          if (pos == null) {
            var ceil =
                db.rows(
                    "SELECT "
                        + id
                        + " AS id FROM "
                        + from
                        + where
                        + " ORDER BY "
                        + id
                        + " DESC LIMIT 1",
                    a);
            var ceiling = ceil.isEmpty() ? new UUID(0, 0) : (UUID) ceil.getFirst().get("id");
            pos =
                p == null && phase == null
                    ? cursors.marketInitial(ceiling)
                    : cursors.initial(ceiling);
          }
          a.put("after", pos.after());
          a.put("ceiling", pos.ceiling());
          var rows =
              db.rows(
                  "SELECT "
                      + (p == null && phase == null ? "p.*" : "v.*")
                      + " FROM "
                      + from
                      + where
                      + " AND "
                      + id
                      + ">:after AND "
                      + id
                      + "<=:ceiling ORDER BY "
                      + id
                      + " LIMIT :limit",
                  a);
          var result = JSON.createObjectNode();
          if (actor.isAdminContext())
            result.put(
                "total",
                number(
                    db.row(
                        "SELECT COUNT(*) AS total FROM "
                            + from
                            + where
                            + " AND "
                            + id
                            + "<=:ceiling",
                        a),
                    "total"));
          var items = result.putArray("items");
          var window = rows.subList(0, Math.min(limit, rows.size()));
          boolean packagePage = p == null && phase == null;
          Map<Object, Map<String, Object>> releases =
              packagePage ? marketReleases(r, window, true) : Map.of();
          var taxonomy = packagePage ? taxonomy() : null;
          if (includeCategories && packagePage && cursor == null)
            taxonomy.options(result, where, a);
          for (var row : window) {
            if (packagePage) {
              items.add(
                  marketPackage(
                      r,
                      row,
                      releases.get(row.get("id")),
                      includeDownloadCount,
                      taxonomy.vocabulary,
                      includeCategories));
            } else if ("review".equals(phase)) {
              items.add(reviewJson(r, (UUID) row.get("review_id"), true));
            } else {
              items.add(versionJson(r, row, true));
            }
          }
          if (rows.size() > limit)
            result.put(
                "nextCursor",
                cursors.encode(
                    r,
                    scope,
                    limit,
                    new ResourceCursor.Position(
                        (UUID) rows.get(limit - 1).get("id"), pos.ceiling(), pos.expires())));
          if (includeInstallAccess) installAccess().decorate(r, result);
          return result;
        };
    return p == null && phase == null ? tx.read(keyset) : tx.write(keyset);
  }

  private JsonNode listPage(
      ResourceAccess.Reader r,
      String kind,
      int limit,
      int page,
      String search,
      String sort,
      boolean includeArchived,
      String tag,
      String tagLocale,
      boolean includeDownloadCount,
      String category,
      boolean includeCategories,
      boolean includeInstallAccess) {
    var taxonomy = taxonomy();
    String query = search == null ? "" : search.trim().toLowerCase(Locale.ROOT);
    String from = "resource.catalog_package p";
    String versionJoin =
        """
         LEFT JOIN resource.catalog_version dv
           ON p.enabled AND dv.tenant_id=p.tenant_id AND dv.package_id=p.id
             AND dv.id=p.default_version_id AND dv.state='published'
        """;
    String taggedFrom =
        from
            + versionJoin
            + """
           LEFT JOIN LATERAL (
             SELECT v.manifest FROM resource.catalog_version v
             WHERE dv.id IS NULL AND v.tenant_id=p.tenant_id AND v.package_id=p.id
               AND (v.author_id=:account OR v.state IN ('published','deprecated')
                    OR (v.state='withdrawn' AND v.release_sequence IS NOT NULL))
             ORDER BY v.id DESC LIMIT 1
           ) latest ON true
           CROSS JOIN LATERAL (
             SELECT coalesce(dv.manifest, latest.manifest) AS manifest
           ) shown
           CROSS JOIN LATERAL (
             SELECT CASE
               WHEN jsonb_typeof(shown.manifest->p.kind->'tags') = 'array'
                 THEN shown.manifest->p.kind->'tags'
               WHEN jsonb_typeof(shown.manifest->'tags') = 'array' THEN shown.manifest->'tags'
               ELSE '[]'::jsonb
             END AS tags
           ) legacy
           CROSS JOIN LATERAL (
             SELECT coalesce(shown.manifest#>'{localizedTags,en}', legacy.tags) AS en,
                    coalesce(shown.manifest#>'{localizedTags,zh-CN}', legacy.tags) AS zh
           ) metadata
          """;
    if (!query.isEmpty() || tag != null) from = taggedFrom;
    else if ("publishedAt".equals(sort)) from += versionJoin;
    String where =
        " WHERE p.tenant_id=:tenant"
            + (includeInstallAccess ? CatalogInstallAccess.LISTED : visible(r))
            + discoverable()
            + (includeArchived ? "" : " AND NOT p.archived")
            + (kind == null ? "" : " AND p.kind=:kind");
    String categoryScope = where;
    if (category != null)
      where += " AND p.category_ids @> jsonb_build_array(CAST(:category AS text))";
    String visibleWhere = where;
    var terms = query.isEmpty() ? Set.<String>of() : taxonomy.vocabulary.matches(query, true);
    var aliases = tag == null ? Set.<String>of() : taxonomy.vocabulary.matches(tag, false);
    if (!query.isEmpty())
      where +=
          """
           AND (p.name LIKE :q ESCAPE '\\'
             OR EXISTS (SELECT 1 FROM unnest(dv.market_search_fields) AS field
                        WHERE field LIKE :q ESCAPE '\\')
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(metadata.en || metadata.zh) AS tags(value)
                        WHERE jsonb_typeof(value) = 'string'
                          AND (lower(value #>> '{}') LIKE :q ESCAPE '\\'
                            OR lower(btrim(value #>> '{}')) IN (:terms))))
          """;
    if (tag != null)
      where +=
          """
           AND EXISTS (
             SELECT 1 FROM jsonb_array_elements(CASE CAST(:tagLocale AS text)
               WHEN 'en' THEN metadata.en WHEN 'zh-CN' THEN metadata.zh
               ELSE metadata.en || metadata.zh END) AS tags(value)
             WHERE jsonb_typeof(value) = 'string' AND (btrim(value #>> '{}') = :tag OR lower(btrim(value #>> '{}')) IN (:aliases))
           )
          """;
    String sortKey = sort == null || sort.isBlank() ? "" : sort;
    String countJoin =
        Set.of("", "installationCount", "downloadCount", "starCount").contains(sortKey)
            ? " JOIN resource.catalog_market_count mc ON mc.tenant_id=p.tenant_id AND mc.package_id=p.id"
            : "";
    String order =
        switch (sortKey) {
          case "name" -> "p.name ASC, p.id ASC";
          case "publishedAt" ->
              """
              coalesce(
                dv.market_published_at,
                CASE
                  WHEN (dv.envelope->'statement'->>'issuedAt') ~ '^[0-9]{4}-'
                  THEN (dv.envelope->'statement'->>'issuedAt')::timestamptz
                  ELSE NULL
                END
              ) DESC NULLS LAST, p.id DESC
              """;
          case "installationCount" -> "mc.installation_count DESC, p.id DESC";
          case "downloadCount" -> "mc.download_count DESC, p.id DESC";
          case "starCount" -> "mc.star_count DESC, p.id DESC";
          default -> "mc.download_count DESC, mc.star_count DESC, p.id DESC";
        };
    var a =
        args(
            r,
            "kind",
            kind,
            "account",
            r.account(),
            "limit",
            limit,
            "offset",
            (long) (page - 1) * limit);
    if (!query.isEmpty())
      a.put("q", "%" + query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%");
    if (category != null) a.put("category", category);
    a.put("terms", terms.isEmpty() ? Collections.singleton(null) : terms);
    if (tag != null) {
      a.put("aliases", aliases.isEmpty() ? Collections.singleton(null) : aliases);
      a.put("tag", tag.strip());
      a.put("tagLocale", tagLocale);
    }
    var rows =
        db.rows(
            "SELECT p.*, COUNT(*) OVER () AS total FROM "
                + from
                + countJoin
                + where
                + " ORDER BY "
                + order
                + " LIMIT :limit OFFSET :offset",
            a);
    var result = JSON.createObjectNode();
    var items = result.putArray("items");
    if (includeCategories) taxonomy.options(result, categoryScope, a);
    var labels =
        db.rows(
            """
          SELECT DISTINCT language, btrim(value #>> '{}') AS label FROM
          """
                + taggedFrom
                + """
          CROSS JOIN LATERAL (VALUES ('en', metadata.en), ('zh-CN', metadata.zh)) AS l(language, labels)
          CROSS JOIN LATERAL jsonb_array_elements(labels) AS t(value)
          """
                + visibleWhere
                + """
            AND jsonb_typeof(value) = 'string' AND btrim(value #>> '{}') <> ''
          ORDER BY language, label
          """,
            a);
    if (!labels.isEmpty()) {
      var options = result.putObject("tagOptions");
      for (var locale : List.of("en", "zh-CN")) {
        var entries = new TreeSet<String>();
        for (var label : labels)
          if (locale.equals(label.get("language")))
            entries.add(taxonomy.vocabulary.label((String) label.get("label"), locale));
        options.set(locale, JSON.valueToTree(entries));
      }
    }
    if (rows.isEmpty()) {
      // A window count has no carrier row on an out-of-range page. The read transaction
      // keeps this fallback count on the same snapshot as the page query.
      long total =
          page == 1
              ? 0
              : number(db.row("SELECT COUNT(*) AS total FROM " + from + where, a), "total");
      return result.put("total", total);
    }
    var releases = marketReleases(r, rows, true);
    for (var row : rows)
      items.add(
          marketPackage(
              r,
              row,
              releases.get(row.get("id")),
              includeDownloadCount,
              taxonomy.vocabulary,
              includeCategories));
    result.put("total", number(rows.getFirst(), "total"));
    if (includeInstallAccess) installAccess().decorate(r, result);
    return result;
  }

  public JsonNode upload(
      AurigaPrincipal actor,
      UUID p,
      ObjectNode metadata,
      byte[] raw,
      List<InputStream> inputs,
      String key,
      String etag) {
    try {
      return uploadOwned(actor, p, metadata, raw, inputs, key, etag);
    } finally {
      inputs.forEach(CatalogWorkflow::close);
    }
  }

  private JsonNode uploadOwned(
      AurigaPrincipal actor,
      UUID p,
      ObjectNode metadata,
      byte[] raw,
      List<InputStream> inputs,
      String key,
      String etag) {
    var r = access.catalogWriter(actor, ResourceAccess.UPLOAD, clock.instant(), true);
    boolean desktop = actor.type() == PrincipalType.DEVICE;
    Function<ResourceAccess.Reader, Map<String, Object>> ownerPackage =
        reader -> desktop ? ownedSubmissionPackage(reader, p) : pkg(reader, p, true);
    var pack = tx.write(() -> ownerPackage.apply(r));
    if (Boolean.TRUE.equals(pack.get("archived"))) throw conflict();
    String version = text(metadata, "version", 128),
        expected = text(metadata, "expectedDigest", 71),
        changeNotes =
            metadata.has("changeNotes")
                ? auriga.common.observability.SensitiveDataMasker.mask(
                    text(metadata, "changeNotes", 4096))
                : null;
    var m = CatalogManifest.parse(raw, pack.get("name").toString(), version, expected);
    if (!pack.get("kind").equals(m.path("kind").asString())) throw invalid();
    if (inputs.size() != m.path("artifacts").size()) {
      inputs.forEach(CatalogWorkflow::close);
      throw invalid();
    }
    var staged = new ArrayList<ObjectStore.Staged>();
    var store = objects.get();
    try {
      boolean plugin = m.path("kind").asString().equals("plugin");
      // Product policy 2026-12-01: shared plugin/skill always start at r1.
      // Validators may later restore auto floors; R2/R3 quorum stays for raised levels.
      String floor = "r1";
      for (int i = 0; i < inputs.size(); i++) {
        var stage = store.putStaged(r.tenant(), inputs.get(i), plugin ? 536870912 : 5242880);
        staged.add(stage);
        var a = m.path("artifacts").get(i);
        if (!stage.object().digest().equals(a.path("digest").asString())
            || stage.object().sizeBytes() != a.path("sizeBytes").asLong()) throw invalid();
        floor =
            plugin
                ? PluginArchiveValidator.validate(store, r.tenant(), stage, m)
                : SkillArchiveValidator.validate(
                    store.openStaged(r.tenant(), stage.id()), stage.object().sizeBytes(), m);
      }
      final String risk = floor;
      var fingerprint = metadata.deepCopy();
      fingerprint.put("rawDigest", expected);
      return mutateSubmission(
          actor,
          ResourceAccess.UPLOAD,
          true,
          "upload/" + p,
          key,
          etag,
          fingerprint,
          ownerPackage::apply,
          x -> {
            var locked = ownerPackage.apply(x);
            match(etag, number(locked, "revision"));
            UUID id = UuidV7.next();
            for (var s : staged) {
              db.lock("object/" + s.object().digest());
              store.commitIfAbsent(x.tenant(), s.id(), s.object());
            }
            var author = access.authorSnapshot(actor, x);
            db.update(
                "INSERT INTO resource.catalog_version(id,tenant_id,package_id,author_id,version,digest,manifest_bytes,manifest,state,minimum_risk,risk,change_notes,market_author_name,market_author_department,created_at) VALUES(:id,:tenant,:p,:author,:version,:digest,:bytes,CAST(:manifest AS jsonb),'draft',:risk,:risk,:changeNotes,:authorName,:authorDepartment,:now)",
                db.args(
                    "id",
                    id,
                    "p",
                    p,
                    "author",
                    x.account(),
                    "version",
                    version,
                    "digest",
                    expected,
                    "bytes",
                    raw,
                    "manifest",
                    m.toString(),
                    "risk",
                    risk,
                    "changeNotes",
                    changeNotes,
                    "authorName",
                    author.name(),
                    "authorDepartment",
                    author.department(),
                    "now",
                    Timestamp.from(clock.instant())));
            for (var a : m.path("artifacts"))
              db.update(
                  "INSERT INTO resource.catalog_artifact(id,tenant_id,package_id,version_id,artifact_id,digest,size_bytes,role) VALUES(:id,:tenant,:p,:v,:artifact,:digest,:size,:role)",
                  db.args(
                      "id",
                      UuidV7.next(),
                      "p",
                      p,
                      "v",
                      id,
                      "artifact",
                      a.path("id").asString(),
                      "digest",
                      a.path("digest").asString(),
                      "size",
                      a.path("sizeBytes").asLong(),
                      "role",
                      a.path("role").asString()));
            db.update(
                "UPDATE resource.catalog_package SET revision=revision+1 WHERE tenant_id=:tenant AND id=:p",
                db.args("p", p));
            operations.recorded(x, "resource.version.upload", id);
            return versionJson(x, ver(x, p, id, false), !desktop);
          });
    } finally {
      RuntimeException cleanup = null;
      for (var stage : staged)
        try {
          store.abort(r.tenant(), stage.id());
        } catch (RuntimeException e) {
          if (cleanup == null) cleanup = e;
          else cleanup.addSuppressed(e);
        }
      if (cleanup != null) throw cleanup;
    }
  }

  private static void close(InputStream in) {
    try {
      in.close();
    } catch (IOException e) {
      /* all remaining streams are still closed */
    }
  }

  public JsonNode submit(
      AurigaPrincipal actor, UUID p, UUID v, ObjectNode body, String key, String etag) {
    String reason = text(body, "reason", 1024);
    return mutateSubmission(
        actor,
        "resource.versions.submit",
        true,
        "submit/" + p + "/" + v,
        key,
        etag,
        body,
        r -> {
          if (actor.type() == PrincipalType.DEVICE) ownedSubmissionPackage(r, p);
          var row = ver(r, p, v, false);
          if (!r.account().equals(row.get("author_id"))) throw forbidden();
        },
        r -> {
          var pack = pkg(r, p, false);
          if (Boolean.TRUE.equals(pack.get("archived"))) throw conflict();
          if (actor.type() == auriga.common.security.PrincipalType.DEVICE
              && !Set.of("plugin", "skill").contains(pack.get("kind"))) throw forbidden();
          var row = ver(r, p, v, false);
          match(etag, number(row, "revision"));
          if (!List.of("draft", "rejected").contains(row.get("state"))) throw conflict();
          UUID review = UuidV7.next();
          long rev = number(row, "revision") + 1;
          var author = access.authorSnapshot(actor, r);
          db.update(
              """
              UPDATE resource.catalog_version
              SET market_author_name=:name,market_author_department=:department
              WHERE tenant_id=:tenant AND id=:id
              """,
              db.args("id", v, "name", author.name(), "department", author.department()));
          var previousPublished =
              db.rows(
                  """
                  SELECT id FROM resource.catalog_version
                  WHERE tenant_id=:tenant AND package_id=:p AND id<>:v AND state='published'
                  ORDER BY release_sequence DESC NULLS LAST, id DESC
                  LIMIT 1
                  """,
                  db.args("p", p, "v", v));
          UUID previousPublishedId =
              previousPublished.isEmpty() ? null : (UUID) previousPublished.getFirst().get("id");
          db.update(
              "UPDATE resource.catalog_version SET state='pending_review',revision=:rev,review_id=:review WHERE tenant_id=:tenant AND id=:id",
              db.args("id", v, "rev", rev, "review", review));
          db.update(
              "INSERT INTO resource.catalog_review(id,tenant_id,package_id,version_id,version_revision,digest,status,submit_reason,created_at,previous_published_version_id) VALUES(:id,:tenant,:p,:v,:rev,:digest,'pending',:submitReason,:now,:previousPublishedId)",
              db.args(
                  "id",
                  review,
                  "p",
                  p,
                  "v",
                  v,
                  "rev",
                  rev,
                  "digest",
                  row.get("digest"),
                  "submitReason",
                  auriga.common.observability.SensitiveDataMasker.mask(reason),
                  "now",
                  Timestamp.from(clock.instant()),
                  "previousPublishedId",
                  previousPublishedId));
          operations.recorded(r, "resource.version.submit", v);
          var receipt = reviewJson(r, review, true);
          receipt.remove("categoryIds");
          return receipt;
        });
  }

  private Map<String, Object> review(ResourceAccess.Reader r, UUID id) {
    var args = db.args("id", id);
    var pointer =
        db.row(
            "SELECT package_id FROM resource.catalog_review WHERE tenant_id=:tenant AND id=:id",
            args);
    var pack = pkg(r, (UUID) pointer.get("package_id"), false);
    var row =
        db.row(
            "SELECT * FROM resource.catalog_review WHERE tenant_id=:tenant AND id=:id FOR UPDATE",
            args);
    row.put("category_ids", pack.get("category_ids"));
    return row;
  }

  ObjectNode reviewJson(ResourceAccess.Reader r, UUID id) {
    return reviewJson(r, id, true);
  }

  ObjectNode reviewJson(ResourceAccess.Reader r, UUID id, boolean extended) {
    var row = review(r, id);
    var v = ver(r, (UUID) row.get("package_id"), (UUID) row.get("version_id"), true);
    var n =
        JSON.createObjectNode()
            .put("reviewId", id.toString())
            .put("authorId", v.get("author_id").toString())
            .put("revision", number(row, "revision"))
            .put("status", row.get("status").toString());
    n.set(
        "categoryIds",
        json(
            row,
            "pending".equals(row.get("status")) && row.get("proposed_categories") != null
                ? "proposed_categories"
                : "category_ids"));
    if (extended) {
      String authorName = resolveDisplayName(r, v.get("market_author_name"), v.get("author_id"));
      if (authorName != null) n.put("authorName", authorName);
      if (v.get("market_author_department") instanceof String department && !department.isBlank())
        n.put("authorDepartment", department);
      if (row.get("submit_reason") instanceof String submitReason && !submitReason.isBlank())
        n.put("submitReason", submitReason);
      if (row.get("created_at") != null)
        n.put("submittedAt", instant(row.get("created_at")).toString());
      if (row.get("previous_published_version_id") instanceof UUID prevId) {
        var prevRows =
            db.rows(
                "SELECT id, version FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:p AND id=:id",
                db.args("p", row.get("package_id"), "id", prevId));
        if (!prevRows.isEmpty()) {
          n.put("previousPublishedVersionId", prevId.toString());
          n.put("previousPublishedVersion", prevRows.getFirst().get("version").toString());
        }
      }
    }
    n.set("version", versionJson(r, v, extended));
    var decisions = n.putArray("decisions");
    for (var d :
        db.rows(
            "SELECT * FROM resource.catalog_decision WHERE tenant_id=:tenant AND review_id=:id ORDER BY id",
            db.args("id", id))) {
      var node =
          JSON.createObjectNode()
              .put("reviewerId", d.get("reviewer_id").toString())
              .put("role", d.get("role").toString())
              .put("decision", d.get("decision").toString())
              .put("reason", d.get("reason").toString())
              .put("digest", d.get("digest").toString())
              .put("versionRevision", number(d, "version_revision"))
              .put("createdAt", instant(d.get("created_at")).toString());
      if (extended) {
        String reviewerName = resolveDisplayName(r, d.get("reviewer_name"), d.get("reviewer_id"));
        if (reviewerName != null) node.put("reviewerName", reviewerName);
        if (d.get("reviewer_department") instanceof String reviewerDepartment
            && !reviewerDepartment.isBlank()) node.put("reviewerDepartment", reviewerDepartment);
      }
      decisions.add(node);
    }
    return n;
  }

  public JsonNode reviewDetail(AurigaPrincipal actor, UUID id) {
    var r = access.catalogAdministrator(actor, "resource.versions.review");
    return tx.write(() -> reviewJson(r, id, true));
  }

  private boolean qualified(ResourceAccess.Reader r, UUID reviewer, String permission) {
    try {
      access.target(r.tenant(), reviewer, permission);
      return true;
    } catch (AurigaException e) {
      return false;
    }
  }

  private boolean quorum(ResourceAccess.Reader r, Map<String, Object> v, UUID review) {
    return quorum(r, v, review, number(v, "revision"));
  }

  private boolean quorum(
      ResourceAccess.Reader r, Map<String, Object> v, UUID review, long expectedVersionRevision) {
    var input =
        JSON.createObjectNode()
            .put("tenantId", r.tenant().toString())
            .put("authorId", v.get("author_id").toString())
            .put("versionRevision", expectedVersionRevision)
            .put("digest", v.get("digest").toString());
    var reviews = input.putArray("reviews");
    var principals = input.putArray("currentPrincipals");
    var seen = new HashSet<UUID>();
    for (var d :
        db.rows(
            "SELECT * FROM resource.catalog_decision WHERE tenant_id=:tenant AND review_id=:id ORDER BY id",
            db.args("id", review))) {
      UUID reviewer = (UUID) d.get("reviewer_id");
      reviews.add(
          JSON.createObjectNode()
              .put("tenantId", r.tenant().toString())
              .put("reviewerId", reviewer.toString())
              .put("role", d.get("role").toString())
              .put("decision", d.get("decision").toString())
              .put("versionRevision", number(d, "version_revision"))
              .put("digest", d.get("digest").toString()));
      if (seen.add(reviewer)) {
        var p =
            JSON.createObjectNode()
                .put("tenantId", r.tenant().toString())
                .put("reviewerId", reviewer.toString());
        var permissions = p.putArray("permissions");
        if (qualified(r, reviewer, "resource.versions.review"))
          permissions.add("resource.versions.review");
        if (qualified(r, reviewer, CatalogReviewPolicy.permission()))
          permissions.add(CatalogReviewPolicy.permission());
        principals.add(p);
      }
    }
    return CatalogReviewPolicy.count(input).allowed(v.get("risk").toString());
  }

  public JsonNode decide(AurigaPrincipal actor, UUID id, ObjectNode body, String key, String etag) {
    String role = text(body, "role", 16),
        decision = text(body, "decision", 16),
        reason = text(body, "reason", 1024);
    if (!Set.of("general", "security").contains(role)
        || !Set.of("approve", "reject").contains(decision)) throw invalid();
    return mutate(
        actor,
        "resource.versions.review",
        true,
        "decide/" + id,
        key,
        etag,
        body,
        r -> {
          if (role.equals("security"))
            access.target(r.tenant(), r.account(), CatalogReviewPolicy.permission());
          CatalogTaxonomy.lock(db);
          review(r, id);
        },
        r -> {
          var review = review(r, id);
          match(etag, number(review, "revision"));
          var v = ver(r, (UUID) review.get("package_id"), (UUID) review.get("version_id"), true);
          if (r.account().equals(v.get("author_id"))) throw forbidden();
          if (!id.equals(v.get("review_id"))
              || !Set.of("pending_review", "approved").contains(v.get("state"))) throw conflict();
          if (counter(body, "versionRevision") != number(v, "revision")
              || !text(body, "digest", 71).equals(v.get("digest")))
            throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
          var proposed =
              body.has("categoryIds")
                  ? body.path("categoryIds")
                  : json(review, "proposed_categories");
          var taxonomy = proposed.isNull() ? null : taxonomy();
          if (body.has("categoryIds")) {
            if (!decision.equals("approve")
                || !Set.of("skill", "plugin").contains(json(v, "manifest").path("kind").asString()))
              throw invalid();
            taxonomy.vocabulary.validateCategories(proposed);
          }
          if (body.has("riskLevel")) {
            String risk = text(body, "riskLevel", 2);
            if (!Set.of("r1", "r2", "r3").contains(risk)
                || risk.compareTo(v.get("risk").toString()) < 0) throw invalid();
            if (!risk.equals(v.get("risk"))) {
              db.update(
                  "UPDATE resource.catalog_version SET risk=:risk,revision=revision+1,state='pending_review' WHERE tenant_id=:tenant AND id=:id",
                  db.args("id", v.get("id"), "risk", risk));
              db.update(
                  "UPDATE resource.catalog_review SET version_revision=version_revision+1,revision=revision+1,status='pending' WHERE tenant_id=:tenant AND id=:id",
                  db.args("id", id));
              operations.recorded(r, "resource.review.decide", id);
              return reviewJson(r, id);
            }
          }
          // Classification edits invalidate stale forms without consuming the decision budget.
          if (number(review, "revision") >= 200
              && number(
                      db.row(
                          "SELECT count(*) AS decisions FROM resource.catalog_decision WHERE tenant_id=:tenant AND review_id=:id",
                          db.args("id", id)),
                      "decisions")
                  >= 199) throw conflict();
          var reviewer = access.authorSnapshot(actor, r);
          db.update(
              "INSERT INTO resource.catalog_decision(id,tenant_id,review_id,reviewer_id,reviewer_name,reviewer_department,role,decision,reason,version_revision,digest,created_at) VALUES(:id,:tenant,:review,:reviewer,:reviewerName,:reviewerDepartment,:role,:decision,:reason,:rev,:digest,:now)",
              db.args(
                  "id",
                  UuidV7.next(),
                  "review",
                  id,
                  "reviewer",
                  r.account(),
                  "reviewerName",
                  reviewer.name(),
                  "reviewerDepartment",
                  reviewer.department(),
                  "role",
                  role,
                  "decision",
                  decision,
                  "reason",
                  auriga.common.observability.SensitiveDataMasker.mask(reason),
                  "rev",
                  number(v, "revision"),
                  "digest",
                  v.get("digest"),
                  "now",
                  Timestamp.from(clock.instant())));
          String status =
              decision.equals("reject") ? "rejected" : quorum(r, v, id) ? "approved" : "pending";
          db.update(
              "UPDATE resource.catalog_review SET status=:status,revision=revision+1,proposed_categories=NULL WHERE tenant_id=:tenant AND id=:id",
              db.args("id", id, "status", status));
          db.update(
              "UPDATE resource.catalog_version SET state=:state WHERE tenant_id=:tenant AND id=:id",
              db.args(
                  "id",
                  v.get("id"),
                  "state",
                  status.equals("pending") ? "pending_review" : status));
          if (taxonomy != null) taxonomy.classifyReview(r, review, proposed, status);
          operations.recorded(r, "resource.review.decide", id);
          return reviewJson(r, id);
        });
  }

  ObjectNode envelope(ResourceAccess.Reader r, Map<String, Object> v, long sequence) {
    var m = json(v, "manifest");
    var issuedAt = ResourceSigning.issuedAt(clock.instant());
    var n =
        JSON.createObjectNode()
            .put("schemaVersion", 2)
            .put("tenantId", r.tenant().toString())
            .put("packageId", v.get("package_id").toString())
            .put("versionId", v.get("id").toString())
            .put("releaseSequence", sequence)
            .put("notAfter", ResourceSigning.time(issuedAt.plusSeconds(86400)));
    var statement =
        JSON.createObjectNode()
            .put("purpose", "resource")
            .put("kind", m.path("kind").asString())
            .put("name", m.path("name").asString())
            .put("version", v.get("version").toString())
            .put("manifestDigest", v.get("digest").toString())
            .put("issuedAt", ResourceSigning.time(issuedAt));
    var digests = statement.putArray("artifactDigests");
    CatalogManifest.artifactDigests(m).forEach(digests::add);
    n.set("statement", statement);
    return signing.get().sign(n, false);
  }

  ObjectNode signDowngrade(ObjectNode authorization) {
    return signing.get().signDowngrade(authorization);
  }

  public JsonNode publish(
      AurigaPrincipal actor, UUID p, UUID id, ObjectNode body, String key, String etag) {
    text(body, "reason", 1024);
    return mutate(
        actor,
        "resource.versions.publish",
        true,
        "publish/" + p + "/" + id,
        key,
        etag,
        body,
        r -> ver(r, p, id, true),
        r -> {
          var pack = pkg(r, p, false);
          if (Boolean.TRUE.equals(pack.get("archived"))) throw conflict();
          var v = ver(r, p, id, true);
          match(etag, number(v, "revision"));
          if (r.account().equals(v.get("author_id"))) throw forbidden();
          if (v.get("cleanup_state") != null) throw conflict();
          boolean republish =
              Set.of("withdrawn", "deprecated").contains(v.get("state"))
                  && v.get("release_sequence") != null;
          boolean reviewSatisfied = false;
          UUID reviewId = (UUID) v.get("review_id");
          if (reviewId != null) {
            if (v.get("state").equals("approved")) {
              reviewSatisfied = quorum(r, v, reviewId);
            } else if (republish) {
              var rev = review(r, reviewId);
              if (id.equals(rev.get("version_id"))
                  && "approved".equals(rev.get("status"))
                  && v.get("digest").equals(rev.get("digest"))) {
                reviewSatisfied = quorum(r, v, reviewId, number(rev, "version_revision"));
              }
            }
          }
          if (!reviewSatisfied)
            throw new AurigaException(
                ErrorCode.of(
                    "resource.review_required", 409, io.grpc.Status.Code.FAILED_PRECONDITION));
          if (revoked(v)) throw forbidden();
          long seq = number(pack, "release_high_water") + 1;
          if (seq > ResourceOperations.MAX) throw conflict();
          var env = envelope(r, v, seq);
          db.update(
              "UPDATE resource.catalog_version SET state='published',revision=revision+1,release_sequence=:seq,envelope=CAST(:env AS jsonb),market_published_at=:published WHERE tenant_id=:tenant AND id=:id",
              db.args(
                  "id",
                  id,
                  "seq",
                  seq,
                  "env",
                  env.toString(),
                  "published",
                  Timestamp.from(clock.instant())));
          db.update(
              "UPDATE resource.catalog_package SET enabled=true,default_version_id=:v,release_high_water=:seq,revision=revision+1 WHERE tenant_id=:tenant AND id=:p",
              db.args("p", p, "v", id, "seq", seq));
          var updated = ver(r, p, id, true);
          events.publish("resource.catalog_version_published", p.toString(), event(updated));
          operations.recorded(r, "resource.version.publish", id);
          return versionJson(r, updated);
        });
  }

  ObjectNode event(Map<String, Object> v) {
    var n =
        JSON.createObjectNode()
            .put("packageId", v.get("package_id").toString())
            .put("versionId", v.get("id").toString())
            .put("version", v.get("version").toString())
            .put("kind", json(v, "manifest").path("kind").asString())
            .put("signatureVersion", 2)
            .put("manifestDigest", v.get("digest").toString())
            .put("revision", number(v, "revision"));
    var a = n.putArray("artifactDigests");
    CatalogManifest.artifactDigests(json(v, "manifest")).forEach(a::add);
    return n;
  }

  boolean revoked(Map<String, Object> v) {
    var digests = new HashSet<>(CatalogManifest.artifactDigests(json(v, "manifest")));
    digests.add(v.get("digest").toString());
    for (var row :
        db.rows(
            "SELECT * FROM resource.resource_revoked_artifact WHERE tenant_id=:tenant", db.args()))
      if (v.get("package_id").equals(row.get("package_id"))
              && v.get("id").equals(row.get("version_id"))
          || digests.contains(row.get("digest"))) return true;
    var list = db.revocations();
    if (list != null && v.get("envelope") != null)
      for (var kid : list.path("revokedKids"))
        if (kid.equals(json(v, "envelope").path("signature").path("kid"))) return true;
    return false;
  }

  public JsonNode withdraw(
      AurigaPrincipal actor, UUID p, UUID id, ObjectNode body, String key, String etag) {
    String mode = text(body, "mode", 16), reason = text(body, "reason", 1024);
    if (!Set.of("withdrawn", "malicious").contains(mode)) throw invalid();
    UUID fallback = null;
    if (body.has("fallbackVersionId") && !body.get("fallbackVersionId").isNull()) {
      if (!mode.equals("withdrawn") || !body.get("fallbackVersionId").isString()) throw invalid();
      try {
        fallback = UUID.fromString(body.get("fallbackVersionId").asString());
      } catch (IllegalArgumentException e) {
        throw invalid();
      }
      if (fallback.equals(id)) throw invalid();
    }
    final UUID fallbackId = fallback;
    return mutate(
        actor,
        "resource.versions.publish",
        true,
        "withdraw/" + p + "/" + id,
        key,
        etag,
        body,
        r -> {
          db.lock("catalog-withdraw");
          ver(r, p, id, true);
        },
        r -> {
          var v = ver(r, p, id, true);
          match(etag, number(v, "revision"));
          if (!Set.of("published", "deprecated", "withdrawn").contains(v.get("state")))
            throw conflict();
          if (fallbackId != null) {
            var fb = ver(r, p, fallbackId, true);
            if (!"published".equals(fb.get("state")) || revoked(fb)) throw conflict();
          }
          var affected = new ArrayList<Map<String, Object>>();
          affected.add(v);
          if (mode.equals("malicious")) {
            db.lock("revocations");
            var digests = new HashSet<>(CatalogManifest.artifactDigests(json(v, "manifest")));
            digests.add(v.get("digest").toString());
            for (var candidate :
                db.rows(
                    "SELECT * FROM resource.catalog_version WHERE tenant_id=:tenant AND id<>:id ORDER BY package_id,id",
                    db.args("id", id)))
              if (CatalogManifest.artifactDigests(json(candidate, "manifest")).stream()
                  .anyMatch(digests::contains)) affected.add(candidate);
            // Match publish's package-before-version lock order, including shared artifacts.
            for (var packageId :
                affected.stream().map(a -> (UUID) a.get("package_id")).distinct().sorted().toList())
              db.row(
                  "SELECT id FROM resource.catalog_package WHERE tenant_id=:tenant AND id=:id FOR UPDATE",
                  db.args("id", packageId));
            affected.replaceAll(
                a ->
                    db.row(
                        "SELECT * FROM resource.catalog_version WHERE tenant_id=:tenant AND id=:id FOR UPDATE",
                        db.args("id", a.get("id"))));
            for (var a : affected) {
              var all = new HashSet<>(CatalogManifest.artifactDigests(json(a, "manifest")));
              all.add(a.get("digest").toString());
              for (String digest : all)
                db.update(
                    "INSERT INTO resource.resource_revoked_artifact(tenant_id,package_id,version_id,digest) VALUES(:tenant,:p,:v,:digest) ON CONFLICT DO NOTHING",
                    db.args("p", a.get("package_id"), "v", a.get("id"), "digest", digest));
            }
            resignRevocations();
          }
          for (var a : affected) {
            db.update(
                "UPDATE resource.catalog_version SET state='withdrawn',revision=revision+1 WHERE tenant_id=:tenant AND id=:id",
                db.args("id", a.get("id")));
            if (fallbackId != null && a.get("id").equals(id)) {
              db.update(
                  "UPDATE resource.catalog_package SET default_version_id=:fb,enabled=true,revision=revision+1 WHERE tenant_id=:tenant AND id=:p AND default_version_id=:v",
                  db.args("p", a.get("package_id"), "v", a.get("id"), "fb", fallbackId));
            } else {
              db.update(
                  "UPDATE resource.catalog_package SET default_version_id=NULL,enabled=false,revision=revision+1 WHERE tenant_id=:tenant AND id=:p AND default_version_id=:v",
                  db.args("p", a.get("package_id"), "v", a.get("id")));
            }
            a.put("revision", number(a, "revision") + 1);
            var e = event(a);
            e.put("mode", mode)
                .put("reason", auriga.common.observability.SensitiveDataMasker.mask(reason));
            events.publish("resource.catalog_version_withdrawn", a.get("package_id").toString(), e);
          }
          operations.recorded(r, "resource.version.withdraw", id);
          return versionJson(r, ver(r, p, id, true));
        });
  }

  public JsonNode updatePackage(
      AurigaPrincipal actor, UUID p, ObjectNode body, String key, String etag) {
    if (body.isEmpty()) throw invalid();
    boolean adminField = body.has("enabled") || body.has("defaultVersionId");
    String visibility = null;
    if (body.has("visibility")) {
      visibility = text(body, "visibility", 16);
      if (!Set.of("tenant", "members", "groups").contains(visibility)) throw invalid();
    }
    Set<UUID> groups = null;
    if (body.has("groupIds")) {
      if (!body.path("groupIds").isArray() || body.path("groupIds").size() > 200) throw invalid();
      groups = new TreeSet<>();
      for (var g : body.path("groupIds")) {
        if (!g.isString()) throw invalid();
        try {
          if (!groups.add(UUID.fromString(g.asString()))) throw invalid();
        } catch (IllegalArgumentException e) {
          throw invalid();
        }
      }
    }
    Boolean enabled = null;
    if (body.has("enabled")) {
      if (!body.get("enabled").isBoolean()) throw invalid();
      enabled = body.get("enabled").asBoolean();
    }
    boolean hasDefaultVersion = body.has("defaultVersionId");
    UUID defaultVersion = null;
    if (hasDefaultVersion && !body.get("defaultVersionId").isNull()) {
      if (!body.get("defaultVersionId").isString()) throw invalid();
      try {
        defaultVersion = UUID.fromString(body.get("defaultVersionId").asString());
      } catch (IllegalArgumentException e) {
        throw invalid();
      }
    }
    boolean isPublisher =
        actor.isAdminContext() && actor.hasPermission("resource.versions.publish");
    if (adminField && !isPublisher) throw forbidden();
    final String nextVis = visibility;
    final Set<UUID> nextGroups = groups;
    final Boolean nextEnabled = enabled;
    final UUID nextDefault = defaultVersion;
    String perm = adminField ? "resource.versions.publish" : ResourceAccess.UPLOAD;
    return mutate(
        actor,
        perm,
        adminField,
        "patch-package/" + p,
        key,
        etag,
        body,
        r -> {
          var pack = pkg(r, p, false);
          if (!isPublisher && !r.account().equals(pack.get("owner_id"))) throw forbidden();
          if (Boolean.TRUE.equals(pack.get("archived"))) throw conflict();
        },
        r -> {
          var pack = pkg(r, p, false);
          if (!isPublisher && !r.account().equals(pack.get("owner_id"))) throw forbidden();
          if (Boolean.TRUE.equals(pack.get("archived"))) throw conflict();
          match(etag, number(pack, "revision"));
          String effVis = nextVis != null ? nextVis : pack.get("visibility").toString();
          Set<UUID> effGroups;
          if (nextGroups != null) {
            effGroups = nextGroups;
          } else if (nextVis != null && !nextVis.equals("groups")) {
            effGroups = Set.of();
          } else {
            effGroups = new TreeSet<>();
            try {
              for (Object g : (Object[]) ((java.sql.Array) pack.get("group_ids")).getArray())
                effGroups.add((UUID) g);
            } catch (java.sql.SQLException e) {
              throw new IllegalStateException(e);
            }
          }
          if (effVis.equals("members") && r.external()) throw forbidden();
          if (effVis.equals("groups") != !effGroups.isEmpty()) throw invalid();
          if (!isPublisher && !r.groups().containsAll(effGroups)) throw forbidden();
          for (UUID g : effGroups) if (!access.groupExists(r.tenant(), g)) throw invalid();

          UUID effDefault = hasDefaultVersion ? nextDefault : (UUID) pack.get("default_version_id");
          boolean effEnabled =
              nextEnabled != null ? nextEnabled : Boolean.TRUE.equals(pack.get("enabled"));
          if (effDefault != null) {
            var v = ver(r, p, effDefault, true);
            if (!"published".equals(v.get("state")) || revoked(v)) throw conflict();
          }
          if (effEnabled && effDefault == null) throw conflict();

          db.update(
              "UPDATE resource.catalog_package SET visibility=:vis,group_ids=CAST(:groups AS uuid[]),enabled=:enabled,default_version_id=:def,revision=revision+1 WHERE tenant_id=:tenant AND id=:p",
              db.args(
                  "p",
                  p,
                  "vis",
                  effVis,
                  "groups",
                  "{" + String.join(",", effGroups.stream().map(UUID::toString).toList()) + "}",
                  "enabled",
                  effEnabled,
                  "def",
                  effDefault));
          operations.recorded(r, "resource.package.update", p);
          return packageJson(pkg(r, p, false));
        });
  }

  public void deletePackage(AurigaPrincipal actor, UUID p, String key, String etag) {
    boolean isPublisher = access.isCatalogPublisher(actor);
    if (!writes.getAsBoolean()) throw new AurigaException(CommonErrors.UNAVAILABLE);
    if (etag == null || key == null) throw invalid();
    operations.operation(
        actor,
        "catalog/delete-package/" + p,
        key,
        JSON.createObjectNode().put("packageId", p.toString()),
        etag,
        r -> {},
        r -> {
          var pack = pkg(r, p, false);
          if (!isPublisher && !r.account().equals(pack.get("owner_id"))) throw forbidden();
          if (!isPublisher
              && actor.type() == auriga.common.security.PrincipalType.DEVICE
              && !Set.of("plugin", "skill").contains(pack.get("kind"))) throw forbidden();
          match(etag, number(pack, "revision"));
          if (Boolean.TRUE.equals(pack.get("archived"))
              || number(pack, "release_high_water") > 0
              || pack.get("default_version_id") != null) throw conflict();
          var blockingVersions =
              db.rows(
                  "SELECT id FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:p AND (state NOT IN ('draft','rejected') OR release_sequence IS NOT NULL) LIMIT 1",
                  db.args("p", p));
          if (!blockingVersions.isEmpty()) throw conflict();
          var refs =
              db.rows(
                  """
                  SELECT 1 FROM resource.catalog_assignment WHERE tenant_id=:tenant AND package_id=:p
                  UNION ALL SELECT 1 FROM resource.catalog_installation WHERE tenant_id=:tenant AND package_id=:p
                  UNION ALL SELECT 1 FROM resource.catalog_ticket WHERE tenant_id=:tenant AND package_id=:p
                  UNION ALL SELECT 1 FROM resource.catalog_assignment_failure WHERE tenant_id=:tenant AND package_id=:p
                  UNION ALL SELECT 1 FROM resource.catalog_plugin_star WHERE tenant_id=:tenant AND package_id=:p
                  LIMIT 1
                  """,
                  db.args("p", p));
          if (!refs.isEmpty()) throw conflict();
          db.update(
              "DELETE FROM resource.catalog_decision WHERE tenant_id=:tenant AND review_id IN (SELECT id FROM resource.catalog_review WHERE tenant_id=:tenant AND package_id=:p)",
              db.args("p", p));
          db.update(
              "DELETE FROM resource.catalog_review WHERE tenant_id=:tenant AND package_id=:p",
              db.args("p", p));
          db.update(
              "DELETE FROM resource.catalog_artifact WHERE tenant_id=:tenant AND package_id=:p",
              db.args("p", p));
          db.update(
              "DELETE FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:p",
              db.args("p", p));
          db.update(
              "DELETE FROM resource.catalog_package WHERE tenant_id=:tenant AND id=:p",
              db.args("p", p));
          operations.recorded(r, "resource.package.delete", p);
          return JSON.createObjectNode().put("deleted", true);
        },
        true,
        () ->
            isPublisher
                ? access.catalogAdministrator(actor, "resource.versions.publish")
                : access.catalogWriter(actor, ResourceAccess.UPLOAD, clock.instant(), true));
  }

  public void deleteVersion(AurigaPrincipal actor, UUID p, UUID v, String key, String etag) {
    boolean isPublisher = access.isCatalogPublisher(actor);
    if (!writes.getAsBoolean()) throw new AurigaException(CommonErrors.UNAVAILABLE);
    if (etag == null || key == null) throw invalid();
    operations.operation(
        actor,
        "catalog/delete-version/" + p + "/" + v,
        key,
        JSON.createObjectNode().put("packageId", p.toString()).put("versionId", v.toString()),
        etag,
        r -> {},
        r -> {
          var pack = pkg(r, p, false);
          if (Boolean.TRUE.equals(pack.get("archived"))) throw conflict();
          if (!isPublisher
              && actor.type() == auriga.common.security.PrincipalType.DEVICE
              && !Set.of("plugin", "skill").contains(pack.get("kind"))) throw forbidden();
          var row = ver(r, p, v, isPublisher);
          if (!isPublisher && !r.account().equals(row.get("author_id"))) throw forbidden();
          match(etag, number(row, "revision"));
          if (!Set.of("draft", "rejected").contains(row.get("state"))
              || row.get("release_sequence") != null
              || v.equals(pack.get("default_version_id"))) throw conflict();
          var refs =
              db.rows(
                  """
                  SELECT 1 FROM resource.catalog_assignment WHERE tenant_id=:tenant AND package_id=:p AND version_id=:v
                  UNION ALL SELECT 1 FROM resource.catalog_installation WHERE tenant_id=:tenant AND package_id=:p AND version_id=:v
                  UNION ALL SELECT 1 FROM resource.catalog_ticket WHERE tenant_id=:tenant AND package_id=:p AND version_id=:v
                  LIMIT 1
                  """,
                  db.args("p", p, "v", v));
          if (!refs.isEmpty()) throw conflict();
          db.update(
              "DELETE FROM resource.catalog_decision WHERE tenant_id=:tenant AND review_id IN (SELECT id FROM resource.catalog_review WHERE tenant_id=:tenant AND package_id=:p AND version_id=:v)",
              db.args("p", p, "v", v));
          db.update(
              "DELETE FROM resource.catalog_review WHERE tenant_id=:tenant AND package_id=:p AND version_id=:v",
              db.args("p", p, "v", v));
          db.update(
              "DELETE FROM resource.catalog_artifact WHERE tenant_id=:tenant AND package_id=:p AND version_id=:v",
              db.args("p", p, "v", v));
          db.update(
              "DELETE FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:p AND id=:v",
              db.args("p", p, "v", v));
          db.update(
              "UPDATE resource.catalog_package SET revision=revision+1 WHERE tenant_id=:tenant AND id=:p",
              db.args("p", p));
          operations.recorded(r, "resource.version.delete", v);
          return JSON.createObjectNode().put("deleted", true);
        },
        true,
        () ->
            isPublisher
                ? access.catalogAdministrator(actor, "resource.versions.publish")
                : access.catalogWriter(actor, ResourceAccess.UPLOAD, clock.instant(), true));
  }

  public JsonNode cancelSubmission(
      AurigaPrincipal actor, UUID p, UUID v, ObjectNode body, String key, String etag) {
    text(body, "reason", 1024);
    return mutateSubmission(
        actor,
        "resource.versions.submit",
        true,
        "cancel-submission/" + p + "/" + v,
        key,
        etag,
        body,
        r -> {
          var row = ver(r, p, v, false);
          if (!r.account().equals(row.get("author_id"))) throw forbidden();
        },
        r -> {
          var pack = pkg(r, p, false);
          if (Boolean.TRUE.equals(pack.get("archived"))) throw conflict();
          if (actor.type() == auriga.common.security.PrincipalType.DEVICE
              && !Set.of("plugin", "skill").contains(pack.get("kind"))) throw forbidden();
          var row = ver(r, p, v, false);
          if (!r.account().equals(row.get("author_id"))) throw forbidden();
          match(etag, number(row, "revision"));
          if (!"pending_review".equals(row.get("state")) || row.get("review_id") == null)
            throw conflict();
          UUID reviewId = (UUID) row.get("review_id");
          var rev = review(r, reviewId);
          if (!"pending".equals(rev.get("status"))) throw conflict();
          db.update(
              "UPDATE resource.catalog_review SET status='cancelled',revision=revision+1,proposed_categories=NULL WHERE tenant_id=:tenant AND id=:id",
              db.args("id", reviewId));
          db.update(
              "UPDATE resource.catalog_version SET state='draft',review_id=NULL,revision=revision+1 WHERE tenant_id=:tenant AND id=:id",
              db.args("id", v));
          operations.recorded(r, "resource.version.cancel_submission", v);
          return versionJson(r, ver(r, p, v, false));
        });
  }

  public JsonNode deprecate(
      AurigaPrincipal actor, UUID p, UUID v, ObjectNode body, String key, String etag) {
    text(body, "reason", 1024);
    return mutate(
        actor,
        "resource.versions.publish",
        true,
        "deprecate/" + p + "/" + v,
        key,
        etag,
        body,
        r -> ver(r, p, v, true),
        r -> {
          var pack = pkg(r, p, false);
          if (Boolean.TRUE.equals(pack.get("archived"))) throw conflict();
          var row = ver(r, p, v, true);
          match(etag, number(row, "revision"));
          if (!"published".equals(row.get("state"))) throw conflict();
          db.update(
              "UPDATE resource.catalog_version SET state='deprecated',revision=revision+1 WHERE tenant_id=:tenant AND id=:id",
              db.args("id", v));
          if (v.equals(pack.get("default_version_id"))) {
            var remaining =
                db.rows(
                    "SELECT id FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:p AND id<>:v AND state='published' ORDER BY release_sequence DESC NULLS LAST, id DESC LIMIT 1",
                    db.args("p", p, "v", v));
            if (remaining.isEmpty()) {
              db.update(
                  "UPDATE resource.catalog_package SET default_version_id=NULL,enabled=false,revision=revision+1 WHERE tenant_id=:tenant AND id=:p",
                  db.args("p", p));
            } else {
              db.update(
                  "UPDATE resource.catalog_package SET default_version_id=:fb,revision=revision+1 WHERE tenant_id=:tenant AND id=:p",
                  db.args("p", p, "fb", remaining.getFirst().get("id")));
            }
          }
          operations.recorded(r, "resource.version.deprecate", v);
          return versionJson(r, ver(r, p, v, true));
        });
  }

  public JsonNode archivePackage(
      AurigaPrincipal actor, UUID p, ObjectNode body, String key, String etag) {
    String reason = text(body, "reason", 1024);
    boolean cascade =
        body.has("cascade") && body.get("cascade").isBoolean() && body.get("cascade").asBoolean();
    if (body.has("cascade") && !body.get("cascade").isBoolean()) throw invalid();
    return mutate(
        actor,
        "resource.versions.publish",
        true,
        "archive-package/" + p,
        key,
        etag,
        body,
        r -> {
          db.lock("catalog-withdraw");
          db.lock("catalog-assignments");
          pkg(r, p, false);
        },
        r -> {
          var pack = pkg(r, p, false);
          match(etag, number(pack, "revision"));
          if (Boolean.TRUE.equals(pack.get("archived"))) throw conflict();
          var liveVersions =
              db.rows(
                  "SELECT * FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:p AND state IN ('published','deprecated') ORDER BY id FOR UPDATE",
                  db.args("p", p));
          var activeAssignments =
              db.rows(
                  "SELECT * FROM resource.catalog_assignment WHERE tenant_id=:tenant AND package_id=:p AND active ORDER BY id FOR UPDATE",
                  db.args("p", p));
          var desktops =
              db.rows(
                  "SELECT id FROM resource.catalog_desktop_assignment WHERE tenant_id=:tenant AND package_id=:p AND active ORDER BY id FOR UPDATE",
                  db.args("p", p));
          if (!cascade
              && (!liveVersions.isEmpty() || !activeAssignments.isEmpty() || !desktops.isEmpty()))
            throw conflict();
          for (var rule : desktops) {
            db.update(
                "UPDATE resource.catalog_desktop_assignment SET active=false,revision=revision+1 WHERE tenant_id=:tenant AND id=:id",
                db.args("id", rule.get("id")));
            assignmentRecorded(r, (UUID) rule.get("id"));
          }
          for (var a : activeAssignments) {
            db.update(
                "UPDATE resource.catalog_assignment SET active=false,revision=revision+1 WHERE tenant_id=:tenant AND id=:id",
                db.args("id", a.get("id")));
            var vRow = ver(r, p, (UUID) a.get("version_id"), true);
            var payload =
                JSON.createObjectNode()
                    .put("id", a.get("id").toString())
                    .put("scope", a.get("scope").toString())
                    .put("targetId", a.get("target_id").toString())
                    .put("installationMode", a.get("installation_mode").toString())
                    .put("revision", number(a, "revision") + 1)
                    .put("active", false);
            payload.set(
                "identity",
                JSON.createObjectNode()
                    .put("tenantId", r.tenant().toString())
                    .put("packageId", p.toString())
                    .put("versionId", vRow.get("id").toString())
                    .put("kind", json(vRow, "manifest").path("kind").asString())
                    .put("version", vRow.get("version").toString())
                    .put("manifestDigest", vRow.get("digest").toString()));
            events.publish("resource.catalog_assignment_changed", a.get("id").toString(), payload);
          }
          String maskedReason = auriga.common.observability.SensitiveDataMasker.mask(reason);
          for (var lv : liveVersions) {
            db.update(
                "UPDATE resource.catalog_version SET state='withdrawn',revision=revision+1 WHERE tenant_id=:tenant AND id=:id",
                db.args("id", lv.get("id")));
            lv.put("revision", number(lv, "revision") + 1);
            var e = event(lv);
            e.put("mode", "withdrawn").put("reason", maskedReason);
            events.publish("resource.catalog_version_withdrawn", p.toString(), e);
          }
          db.update(
              "UPDATE resource.catalog_package SET archived=true,archived_at=:now,enabled=false,default_version_id=NULL,revision=revision+1 WHERE tenant_id=:tenant AND id=:p",
              db.args("p", p, "now", Timestamp.from(clock.instant())));
          operations.recorded(r, "resource.package.archive", p);
          return packageJson(pkg(r, p, false));
        });
  }

  private CatalogCleanup cleanupService() {
    return new CatalogCleanup(this, tx, db, access, operations, events, objects, clock);
  }

  public JsonNode cleanupPreview(AurigaPrincipal actor, UUID p) {
    return cleanupService().preview(actor, p);
  }

  public JsonNode cleanup(AurigaPrincipal actor, UUID p, ObjectNode body, String key, String etag) {
    if (!writes.getAsBoolean()) throw new AurigaException(CommonErrors.UNAVAILABLE);
    return cleanupService().execute(actor, p, body, key, etag);
  }

  private CatalogPurge purgeService() {
    return new CatalogPurge(this, tx, db, access, operations, objects, clock);
  }

  public JsonNode purgePreview(AurigaPrincipal actor, UUID p) {
    return purgeService().preview(actor, p);
  }

  public JsonNode purge(AurigaPrincipal actor, UUID p, ObjectNode body, String key, String etag) {
    return purgeService().execute(actor, p, body, key, etag);
  }

  void retryCleanup() {
    if (!writes.getAsBoolean()) return;
    cleanupService().retry();
    purgeService().drain(null);
  }

  public JsonNode impact(AurigaPrincipal actor, UUID p, UUID v) {
    var r =
        access.catalogAdministratorAny(
            actor, "resource.versions.publish", "resource.versions.review");
    return tx.write(
        () -> {
          pkg(r, p, false, false);
          if (v != null) ver(r, p, v, true, false);
          long publishedCount =
              number(
                  db.row(
                      "SELECT COUNT(*)::bigint AS total FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:p AND state='published'",
                      db.args("p", p)),
                  "total");
          String assignSql =
              "SELECT installation_mode, COUNT(*)::bigint AS total FROM (SELECT tenant_id,package_id,version_id,installation_mode,active FROM resource.catalog_assignment UNION ALL SELECT tenant_id,package_id,version_id,installation_mode,active FROM resource.catalog_desktop_assignment) a WHERE tenant_id=:tenant AND package_id=:p AND active"
                  + (v != null ? " AND version_id=:v" : "")
                  + " GROUP BY installation_mode";
          long req = 0, def = 0, opt = 0;
          for (var row :
              db.rows(assignSql, v != null ? db.args("p", p, "v", v) : db.args("p", p))) {
            long c = number(row, "total");
            switch (row.get("installation_mode").toString()) {
              case "required" -> req = c;
              case "default" -> def = c;
              case "optional" -> opt = c;
              default -> {}
            }
          }
          long desktopInstalls =
              number(
                  db.row(
                      "SELECT COUNT(DISTINCT client_id)::bigint AS total FROM resource.catalog_installation WHERE tenant_id=:tenant AND package_id=:p"
                          + (v != null ? " AND version_id=:v" : "")
                          + " AND COALESCE(market_installed, document->'report'->>'state' IN ('applied','disabled'))",
                      v != null ? db.args("p", p, "v", v) : db.args("p", p)),
                  "total");
          var out =
              JSON.createObjectNode()
                  .put("packageId", p.toString())
                  .put("publishedVersionCount", publishedCount)
                  .put("assignmentCount", req + def + opt)
                  .put("requiredAssignmentCount", req)
                  .put("defaultAssignmentCount", def)
                  .put("optionalAssignmentCount", opt)
                  .put("installationCount", desktopInstalls);
          if (v == null) out.putNull("versionId");
          else out.put("versionId", v.toString());
          return out;
        });
  }

  private void resignRevocations() {
    var old = db.revocations();
    long revision = old == null ? 1 : old.path("revision").asLong() + 1;
    if (revision > ResourceOperations.MAX) throw conflict();
    var issuedAt = ResourceSigning.issuedAt(clock.instant());
    var list =
        JSON.createObjectNode()
            .put("schemaVersion", 1)
            .put("tenantId", auriga.common.context.TenantContext.require().toString())
            .put("revision", revision)
            .put("issuedAt", ResourceSigning.time(issuedAt))
            .put("expiresAt", ResourceSigning.time(issuedAt.plusSeconds(86400)));
    list.set("revokedKids", old == null ? JSON.createArrayNode() : old.path("revokedKids"));
    var all = list.putArray("revokedArtifacts");
    for (var row :
        db.rows(
            "SELECT * FROM resource.resource_revoked_artifact WHERE tenant_id=:tenant ORDER BY package_id,version_id,digest",
            db.args()))
      all.add(
          JSON.createObjectNode()
              .put("packageId", row.get("package_id").toString())
              .put("versionId", row.get("version_id").toString())
              .put("digest", row.get("digest").toString()));
    if (all.size() > 8192) throw conflict();
    db.saveRevocations(signing.get().sign(list, true));
  }

  public InputStream download(
      AurigaPrincipal actor, UUID p, UUID id, String artifact, boolean range) {
    if (range) throw invalid();
    var r = access.catalogMember(actor);
    return tx.write(
        () -> {
          var pack = pkg(r, p, false);
          boolean reviewer =
              actor.isAdminContext() && actor.hasPermission("resource.versions.review");
          boolean publisher =
              actor.isAdminContext() && actor.hasPermission("resource.versions.publish");
          boolean adminAccess = reviewer || publisher;
          if (reviewer) access.administrator(actor, "resource.versions.review");
          else if (publisher) access.administrator(actor, "resource.versions.publish");
          var v = ver(r, p, id, adminAccess);
          if (!adminAccess
              && !access.trustedCloud(actor, null)
              && (r.desktop() || !r.account().equals(v.get("author_id"))))
            installAccess().checkVersion(r, p, id);
          if (v.get("cleanup_state") != null || revoked(v)) throw missing();
          boolean author = r.account().equals(v.get("author_id"));
          if (!author
              && !adminAccess
              && (!v.get("state").equals("published")
                  || !Boolean.TRUE.equals(pack.get("enabled"))
                  || revoked(v))) throw missing();
          if (artifact == null) return new ByteArrayInputStream((byte[]) v.get("manifest_bytes"));
          var a =
              db.row(
                  "SELECT * FROM resource.catalog_artifact WHERE tenant_id=:tenant AND package_id=:p AND version_id=:v AND artifact_id=:a",
                  db.args("p", p, "v", id, "a", artifact));
          return objects
              .get()
              .open(
                  r.tenant(),
                  new ObjectStore.ObjectInfo(a.get("digest").toString(), number(a, "size_bytes")));
        });
  }
}
