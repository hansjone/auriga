package auriga.resource.app;

import static auriga.resource.persistence.ResourceWorkflowStore.number;
import static auriga.resource.web.ResourceBody.*;

import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.security.AurigaPrincipal;
import auriga.resource.objectstore.ObjectStore;
import auriga.resource.persistence.ResourceStore;
import auriga.resource.persistence.ResourceWorkflowStore;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.util.*;
import java.util.function.Supplier;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Permanent administrator deletion, independent of the author's draft deletion workflow. */
record CatalogPurge(
    CatalogWorkflow catalog,
    ResourceStore tx,
    ResourceWorkflowStore db,
    ResourceAccess access,
    ResourceOperations audit,
    Supplier<ObjectStore> objects,
    Clock clock) {
  private static final String PUBLISH = "resource.versions.publish";

  JsonNode preview(AurigaPrincipal actor, UUID p) {
    var reader = access.administrator(actor, PUBLISH);
    return tx.read(() -> snapshot(reader, catalog.discoverablePackage(reader, p, false)));
  }

  private static final String LIVE =
      CatalogCleanup.REFERENCES
          + """
      SELECT (SELECT count(*) FROM installations) AS installs,
             (SELECT count(*) FROM resource.catalog_assignment
               WHERE tenant_id=:tenant AND package_id=:p AND active) AS assignments,
             EXISTS (SELECT 1 FROM grants) AS granted,
             EXISTS (SELECT 1 FROM resource.catalog_review
                      WHERE tenant_id=:tenant AND package_id=:p AND status='pending') AS review,
             EXISTS (SELECT 1 FROM resource.catalog_ticket
                      WHERE tenant_id=:tenant AND package_id=:p AND consumed_at IS NULL
                        AND expires_at>:now) AS ticket
      """;

  private ObjectNode snapshot(ResourceAccess.Reader r, Map<String, Object> pack) {
    if (!Set.of("plugin", "skill").contains(pack.get("kind")))
      throw new AurigaException(CommonErrors.NOT_FOUND);
    var p = (UUID) pack.get("id");
    var now = clock.instant();
    var args = db.args("p", p, "now", Timestamp.from(now), "epoch", now.getEpochSecond());
    var live = db.row(LIVE, args);
    var versions =
        db.rows(
            """
        SELECT id,revision,state,cleanup_state FROM resource.catalog_version
         WHERE tenant_id=:tenant AND package_id=:p ORDER BY id
        """,
            args);
    var result =
        JSON.createObjectNode()
            .put("name", pack.get("name").toString())
            .put("versionCount", versions.size())
            .put("installationCount", number(live, "installs"))
            .put("assignmentCount", number(live, "assignments"));
    var reasons = result.putArray("reasons");
    if (pack.get("default_version_id") != null
        || versions.stream().anyMatch(v -> "published".equals(v.get("state"))))
      reasons.add("published");
    if (Boolean.TRUE.equals(live.get("review"))
        || versions.stream().anyMatch(v -> "pending_review".equals(v.get("state"))))
      reasons.add("review");
    if (number(live, "assignments") > 0) reasons.add("assignment");
    if (number(live, "installs") > 0) reasons.add("installation");
    if (Boolean.TRUE.equals(live.get("ticket"))) reasons.add("ticket");
    if (Boolean.TRUE.equals(live.get("granted"))) reasons.add("grant");
    if (versions.stream()
        .anyMatch(v -> v.get("cleanup_state") != null && !"cleaned".equals(v.get("cleanup_state"))))
      reasons.add("cleanup");

    var fingerprint =
        new StringBuilder("purge/")
            .append(r.tenant())
            .append('/')
            .append(r.account())
            .append('/')
            .append(p)
            .append('/')
            .append(pack.get("revision"));
    for (var v : versions)
      fingerprint
          .append('/')
          .append(v.get("id"))
          .append(':')
          .append(v.get("revision"))
          .append(':')
          .append(v.get("state"))
          .append(':')
          .append(v.get("cleanup_state"));
    long total = 0, reclaimable = 0;
    var seen = new HashMap<String, Long>();
    for (var f : db.rows(CatalogCleanup.FILES, args)) {
      var digest = (String) f.get("digest");
      long size = number(f, "size_bytes"), refs = number(f, "refs");
      fingerprint
          .append('/')
          .append(f.get("version_id"))
          .append(':')
          .append(digest)
          .append(':')
          .append(size)
          .append(':')
          .append(refs);
      long count = seen.merge(digest, 1L, Long::sum);
      if (count == 1) total += size;
      if (count == refs) reclaimable += size;
    }
    result.put("totalBytes", total).put("reclaimableBytes", reclaimable);
    return result.put(
        "token", ResourceOperations.hash(fingerprint.append('/').append(result).toString()));
  }

  JsonNode execute(AurigaPrincipal actor, UUID p, ObjectNode body, String key, String etag) {
    access.administrator(actor, PUBLISH);
    String name = text(body, "name", 64), token = text(body, "token", 64);
    if (!token.matches("[0-9a-f]{64}")) throw invalid();
    tx.writeIndependent(
        () ->
            catalog.mutate(
                actor,
                PUBLISH,
                true,
                "purge/" + p,
                key,
                etag,
                body,
                r -> {
                  if (!actor.steppedUpWithin(Duration.ofMinutes(10), clock.instant()))
                    throw AurigaException.of(CommonErrors.STEP_UP_REQUIRED, "maxAgeSeconds", 600L);
                },
                r -> {
                  // Replays must work after deletion. Acquire the package only for the first
                  // execution.
                  db.lock("catalog-withdraw");
                  db.lock("catalog-assignments");
                  var pack = catalog.discoverablePackage(r, p, true);
                  db.rows(
                      "SELECT id FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:p ORDER BY id FOR UPDATE",
                      db.args("p", p));
                  var current = snapshot(r, pack);
                  if (!("\"" + token + "\"").equals(etag)
                      || !token.equals(current.path("token").asString()))
                    throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
                  if (!name.equals(pack.get("name"))) throw invalid();
                  if (!current.path("reasons").isEmpty()) throw CatalogStatePolicy.conflict();
                  erase(p);
                  audit.recorded(r, "resource.package.purge", p, name);
                  return JSON.createObjectNode().put("packageId", p.toString());
                }));
    drain(p);
    long pending =
        tx.read(
            () ->
                number(
                    db.row(
                        "SELECT count(*) AS n FROM resource.catalog_purge_file WHERE tenant_id=:tenant AND package_id=:p",
                        db.args("p", p)),
                    "n"));
    return JSON.createObjectNode().put("packageId", p.toString()).put("pendingFiles", pending);
  }

  private void erase(UUID p) {
    var args = db.args("p", p, "now", Timestamp.from(clock.instant()));
    db.update(
        """
      INSERT INTO resource.catalog_purge_file(tenant_id,package_id,digest,due)
      SELECT DISTINCT tenant_id,package_id,digest,CAST(:now AS timestamptz) FROM resource.catalog_artifact
       WHERE tenant_id=:tenant AND package_id=:p
      """,
        args);
    db.update(
        """
      DELETE FROM resource.catalog_decision WHERE tenant_id=:tenant AND review_id IN
        (SELECT id FROM resource.catalog_review WHERE tenant_id=:tenant AND package_id=:p)
      """,
        args);
    // Mixed distributions and signed views are immutable snapshots shared by other packages.
    // Drop their obsolete per-package grants and selections, never the whole distribution.
    for (String table :
        List.of(
            "node_grant",
            "ticket",
            "installation",
            "instance_installation",
            "instance_counter",
            "shared_installation",
            "placement_selection",
            "assignment_failure",
            "assignment",
            "plugin_star",
            "review",
            "artifact",
            "version"))
      db.update(
          "DELETE FROM resource.catalog_" + table + " WHERE tenant_id=:tenant AND package_id=:p",
          args);
    db.update("DELETE FROM resource.catalog_package WHERE tenant_id=:tenant AND id=:p", args);
  }

  void drain(UUID p) {
    var due =
        tx.read(
            () ->
                db.rows(
                    """
      SELECT tenant_id,package_id,digest FROM resource.catalog_purge_file
       WHERE tenant_id=:tenant AND due<=:now
      """
                        + (p == null ? "" : " AND package_id=:p")
                        + " ORDER BY due,package_id,digest LIMIT 100",
                    db.args("now", Timestamp.from(clock.instant()), "p", p)));
    for (var row : due)
      collect(
          (UUID) row.get("tenant_id"), (UUID) row.get("package_id"), (String) row.get("digest"));
  }

  private void collect(UUID tenant, UUID p, String digest) {
    var args = db.args("p", p, "digest", digest, "now", Timestamp.from(clock.instant()));
    try {
      tx.writeIndependent(
          () -> {
            if (db.rows(
                    """
          SELECT digest FROM resource.catalog_purge_file
           WHERE tenant_id=:tenant AND package_id=:p AND digest=:digest AND due<=:now
           FOR UPDATE SKIP LOCKED
          """,
                    args)
                .isEmpty()) return false;
            db.lock("object/" + digest);
            if (ResourceGarbageCollector.unreferenced(db, digest))
              CatalogCleanup.remove(
                  db, objects.get(), new ObjectStore.GarbageCandidate(tenant, digest));
            return db.update(
                    "DELETE FROM resource.catalog_purge_file WHERE tenant_id=:tenant AND package_id=:p AND digest=:digest",
                    args)
                > 0;
          });
    } catch (RuntimeException failure) {
      org.slf4j.LoggerFactory.getLogger(CatalogPurge.class)
          .warn("Catalog file removal will retry for package {}", p);
      args.put("due", Timestamp.from(clock.instant().plusSeconds(60)));
      tx.writeIndependent(
          () ->
              db.update(
                  """
          UPDATE resource.catalog_purge_file SET due=:due
           WHERE tenant_id=:tenant AND package_id=:p AND digest=:digest AND due<=:now
          """,
                  args));
    }
  }
}
