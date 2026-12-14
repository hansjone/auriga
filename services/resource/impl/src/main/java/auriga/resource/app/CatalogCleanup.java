package auriga.resource.app;

import static auriga.resource.persistence.ResourceWorkflowStore.number;
import static auriga.resource.web.ResourceBody.*;

import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.events.EventPublisher;
import auriga.common.security.AurigaPrincipal;
import auriga.resource.objectstore.ObjectStore;
import auriga.resource.persistence.ResourceStore;
import auriga.resource.persistence.ResourceWorkflowStore;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.*;
import java.util.function.Supplier;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Explicitly retired releases only. Never infer a deletion request from age or a withdrawal. */
record CatalogCleanup(
    CatalogWorkflow catalog,
    ResourceStore tx,
    ResourceWorkflowStore db,
    ResourceAccess access,
    ResourceOperations audit,
    EventPublisher events,
    Supplier<ObjectStore> objects,
    Clock clock) {
  private static final String PUBLISH = "resource.versions.publish";

  JsonNode preview(AurigaPrincipal actor, UUID p) {
    var reader = access.catalogAdministrator(actor, PUBLISH);
    return tx.read(() -> snapshot(reader, catalog.pkg(reader, p, false, false)));
  }

  // Count both applied and in-flight intent. A removed desktop report or a collected cloud
  // tombstone is history. A dedicated choice and its materialization denote one installation.
  static final String REFERENCES =
      """
      WITH installations AS (
        SELECT version_id AS id, 'desktop' AS kind, client_id AS target
          FROM resource.catalog_installation
         WHERE tenant_id=:tenant AND package_id=:p
           AND (market_installed IS TRUE OR document->>'state' IS DISTINCT FROM 'removed')
        UNION
        SELECT (resource#>>'{identity,versionId}')::uuid, 'cloud', instance_id
          FROM resource.catalog_instance_installation
         WHERE tenant_id=:tenant AND package_id=:p
           AND (market_installed IS TRUE OR collected_generation IS NULL)
        UNION
        SELECT (s.identity->>'versionId')::uuid, 'placement', s.placement_id
          FROM resource.catalog_placement_selection s
         WHERE s.tenant_id=:tenant AND s.package_id=:p AND s.desired_state <> 'REMOVED'
           AND NOT EXISTS (SELECT 1 FROM resource.catalog_shared_view w
                            WHERE w.tenant_id=s.tenant_id AND w.placement_id=s.placement_id
                              AND w.epoch>s.epoch)
        UNION
        SELECT (s.selection#>>'{identity,versionId}')::uuid, 'placement', s.placement_id
          FROM resource.catalog_shared_installation s
          JOIN resource.catalog_shared_view w USING (tenant_id,placement_id)
         WHERE s.tenant_id=:tenant AND s.package_id=:p AND s.active AND w.expires_at>:epoch
      ), grants AS (
        SELECT DISTINCT g.version_id FROM resource.catalog_node_grant g
          JOIN resource.catalog_distribution d ON d.tenant_id=g.tenant_id AND d.id=g.distribution_id
         WHERE g.tenant_id=:tenant AND g.package_id=:p AND d.lifecycle IN ('pending','active')
           AND EXISTS (SELECT 1 FROM jsonb_array_elements(d.resolution->'resources') r
                        WHERE r#>>'{identity,versionId}'=g.version_id::text)
      )
      """;

  private static final String VERSIONS =
      REFERENCES
          + """
      SELECT v.id, v.state, v.revision, v.release_sequence, v.cleanup_state,
             COALESCE(i.n,0) AS installs, g.version_id IS NOT NULL AS granted,
             EXISTS (SELECT 1 FROM resource.catalog_review rev
                      WHERE rev.tenant_id=:tenant AND rev.package_id=:p AND rev.status='pending'
                        AND rev.previous_published_version_id=v.id) AS under_review,
             EXISTS (SELECT 1 FROM resource.catalog_assignment a
                      WHERE a.tenant_id=:tenant AND a.package_id=:p AND a.version_id=v.id
                        AND a.active) AS assigned,
             EXISTS (SELECT 1 FROM resource.catalog_ticket t
                      WHERE t.tenant_id=:tenant AND t.package_id=:p AND t.version_id=v.id
                        AND t.consumed_at IS NULL AND t.expires_at>:now) AS ticket
        FROM resource.catalog_version v
        LEFT JOIN (SELECT id,count(*) AS n FROM installations GROUP BY id) i ON i.id=v.id
        LEFT JOIN grants g ON g.version_id=v.id
       WHERE v.tenant_id=:tenant AND v.package_id=:p
         AND (v.release_sequence IS NOT NULL OR v.author_id=:actor)
       ORDER BY v.id
      """;

  static final String FILES =
      """
      WITH files AS (
        SELECT DISTINCT version_id, digest, size_bytes
          FROM resource.catalog_artifact WHERE tenant_id=:tenant AND package_id=:p
      ), counts AS (
        SELECT d.digest,
               (SELECT count(DISTINCT a.version_id) FROM resource.catalog_artifact a
                 WHERE a.tenant_id=:tenant AND a.digest=d.digest) +
               (SELECT count(*) FROM resource.resource_version v
                 WHERE v.tenant_id=:tenant AND v.digest=d.digest) AS refs
          FROM (SELECT DISTINCT digest FROM files) d
      )
      SELECT f.*, c.refs FROM files f JOIN counts c USING (digest) ORDER BY version_id,digest
      """;

  private ObjectNode snapshot(ResourceAccess.Reader r, Map<String, Object> pack) {
    var p = (UUID) pack.get("id");
    if (!Set.of("plugin", "skill").contains(pack.get("kind")))
      throw new AurigaException(CommonErrors.NOT_FOUND);
    Instant now = clock.instant();
    var args =
        db.args(
            "p",
            p,
            "actor",
            r.account(),
            "now",
            Timestamp.from(now),
            "epoch",
            now.getEpochSecond());
    var result = JSON.createObjectNode();
    var items = result.putArray("items");
    var versions = new HashMap<UUID, ObjectNode>();
    var fingerprint =
        new StringBuilder()
            .append(r.tenant())
            .append('/')
            .append(r.account())
            .append('/')
            .append(p)
            .append('/')
            .append(pack.get("revision"));
    for (var v : db.rows(VERSIONS, args)) {
      UUID id = (UUID) v.get("id");
      fingerprint
          .append('/')
          .append(id)
          .append(':')
          .append(v.get("revision"))
          .append(':')
          .append(v.get("state"));
      var item =
          items
              .addObject()
              .put("id", id.toString())
              .put("installationCount", number(v, "installs"))
              .put("sizeBytes", 0L);
      versions.put(id, item);
      var reasons = item.putArray("reasons");
      if (id.equals(pack.get("default_version_id"))) reasons.add("current");
      if (v.get("release_sequence") == null)
        reasons.add("pending_review".equals(v.get("state")) ? "review" : "unreleased");
      if (Boolean.TRUE.equals(v.get("under_review"))) reasons.add("review");
      if (Boolean.TRUE.equals(v.get("assigned"))) reasons.add("assignment");
      if (number(v, "installs") > 0) reasons.add("installation");
      if (Boolean.TRUE.equals(v.get("ticket"))) reasons.add("ticket");
      if (Boolean.TRUE.equals(v.get("granted"))) reasons.add("grant");
      String status = (String) v.get("cleanup_state");
      if (status == null || "failed".equals(status) && !reasons.isEmpty())
        status = reasons.isEmpty() ? "available" : "blocked";
      item.put("status", status);
      item.putArray("files");
    }
    var seen = new HashSet<String>();
    var eligible = new HashMap<String, Long>();
    long total = 0, reclaimable = 0;
    for (var row : db.rows(FILES, args)) {
      var item = versions.get(row.get("version_id"));
      if (item == null) continue;
      var digest = (String) row.get("digest");
      long size = number(row, "size_bytes"), refs = number(row, "refs");
      item.put("sizeBytes", item.path("sizeBytes").asLong() + size);
      item.withArray("files")
          .addObject()
          .put("digest", digest)
          .put("sizeBytes", size)
          .put("references", refs);
      if (seen.add(digest)) total += size;
      if (Set.of("available", "failed").contains(item.path("status").asString())
          && eligible.merge(digest, 1L, Long::sum) == refs) reclaimable += size;
    }
    result.put("totalBytes", total).put("reclaimableBytes", reclaimable);
    return result.put(
        "token", ResourceOperations.hash(fingerprint.append('/').append(result).toString()));
  }

  JsonNode execute(AurigaPrincipal actor, UUID p, ObjectNode body, String key, String etag) {
    access.catalogAdministrator(actor, PUBLISH);
    String token = text(body, "token", 64);
    var ids = body.path("ids");
    if (!ids.isArray() || ids.isEmpty() || ids.size() > 100 || !token.matches("[0-9a-f]{64}"))
      throw invalid();
    var selected = new TreeSet<UUID>();
    for (var id : ids) {
      if (!id.isString()) throw invalid();
      try {
        UUID value = UUID.fromString(id.asString());
        if (!value.toString().equals(id.asString()) || !selected.add(value)) throw invalid();
      } catch (IllegalArgumentException badId) {
        throw invalid();
      }
    }
    // Commit the complete batch, its audit trail and any withdrawal events before touching files.
    tx.writeIndependent(
        () ->
            catalog.mutate(
                actor,
                PUBLISH,
                true,
                "cleanup/" + p,
                key,
                etag,
                body,
                r -> {
                  db.lock("catalog-withdraw");
                  db.lock("catalog-assignments");
                  catalog.pkg(r, p, false);
                },
                r -> {
                  var pack = catalog.pkg(r, p, false);
                  var current = snapshot(r, pack);
                  if (!("\"" + token + "\"").equals(etag)
                      || !token.equals(current.path("token").asString()))
                    throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
                  var allowed = new HashSet<UUID>();
                  for (var item : current.path("items"))
                    if (Set.of("available", "failed").contains(item.path("status").asString()))
                      allowed.add(uuid(item, "id"));
                  if (!allowed.containsAll(selected)) throw CatalogStatePolicy.conflict();
                  for (UUID id : selected) retire(r, p, id);
                  db.update(
                      "UPDATE resource.catalog_package SET revision=revision+1 WHERE tenant_id=:tenant AND id=:p",
                      db.args("p", p));
                  return JSON.createObjectNode().put("accepted", true);
                }));
    for (UUID id : selected) collect(actor.tenantId(), id);
    return preview(actor, p);
  }

  private void retire(ResourceAccess.Reader r, UUID p, UUID id) {
    var row = catalog.ver(r, p, id, true);
    db.update(
        """
        UPDATE resource.catalog_version
           SET state='withdrawn', revision=revision+1, cleanup_state='pending',
               cleanup_actor=:actor, cleanup_requested_at=:now, cleanup_due=:now
         WHERE tenant_id=:tenant AND package_id=:p AND id=:id
        """,
        db.args("actor", r.account(), "now", Timestamp.from(clock.instant()), "p", p, "id", id));
    if (!"withdrawn".equals(row.get("state"))) {
      var event =
          catalog
              .event(row)
              .put("revision", number(row, "revision") + 1)
              .put("mode", "withdrawn")
              .put("reason", "Manual release cleanup");
      events.publish("resource.catalog_version_withdrawn", p.toString(), event);
    }
    audit.recorded(r, "resource.version.cleanup", id);
  }

  void retry() {
    var rows =
        tx.read(
            () ->
                db.rows(
                    """
        SELECT tenant_id,id FROM resource.catalog_version
         WHERE tenant_id=:tenant AND cleanup_due<=:now ORDER BY cleanup_due,id LIMIT 100
        """,
                    db.args("now", Timestamp.from(clock.instant()))));
    for (var row : rows) collect((UUID) row.get("tenant_id"), (UUID) row.get("id"));
  }

  private void collect(UUID tenant, UUID id) {
    try {
      tx.writeIndependent(
          () -> {
            var args = db.args("id", id);
            if (db.rows(
                    """
            SELECT id FROM resource.catalog_version
             WHERE tenant_id=:tenant AND id=:id AND cleanup_state IN ('pending','failed')
             FOR UPDATE SKIP LOCKED
            """,
                    args)
                .isEmpty()) return false;
            var store = objects.get();
            for (var row :
                db.rows(
                    """
            SELECT DISTINCT digest FROM resource.catalog_artifact
             WHERE tenant_id=:tenant AND version_id=:id ORDER BY digest
            """,
                    args)) {
              String digest = (String) row.get("digest");
              db.lock("object/" + digest);
              var file = db.args("id", id, "digest", digest);
              db.update(
                  "DELETE FROM resource.catalog_artifact WHERE tenant_id=:tenant AND version_id=:id AND digest=:digest",
                  file);
              if (ResourceGarbageCollector.unreferenced(db, digest))
                remove(db, store, new ObjectStore.GarbageCandidate(tenant, digest));
            }
            return db.update(
                    "UPDATE resource.catalog_version SET cleanup_state='cleaned',cleanup_due=NULL WHERE tenant_id=:tenant AND id=:id",
                    args)
                > 0;
          });
    } catch (RuntimeException failure) {
      org.slf4j.LoggerFactory.getLogger(CatalogCleanup.class)
          .warn("Catalog cleanup will retry for version {}", id);
      tx.writeIndependent(
          () ->
              db.update(
                  """
          UPDATE resource.catalog_version SET cleanup_state='failed',cleanup_due=:due
           WHERE tenant_id=:tenant AND id=:id AND cleanup_state IN ('pending','failed')
          """,
                  db.args("due", Timestamp.from(clock.instant().plusSeconds(60)), "id", id)));
    }
  }

  // A crash after unlink but before commit leaves a retryable DB reference to an absent file.
  static void remove(
      ResourceWorkflowStore db, ObjectStore store, ObjectStore.GarbageCandidate file) {
    if (store.deleteExpired(
        file, Instant.MAX, () -> ResourceGarbageCollector.unreferenced(db, file.digest()))) return;
    try {
      store.stat(file.tenant(), file.digest());
    } catch (AurigaException failure) {
      if (failure.errorCode().equals(CommonErrors.NOT_FOUND)) return;
      throw failure;
    }
    throw new AurigaException(CommonErrors.UNAVAILABLE);
  }
}
