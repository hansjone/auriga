package auriga.resource.app;

import static auriga.resource.app.CatalogVocabulary.conflict;
import static auriga.resource.persistence.ResourceWorkflowStore.json;
import static auriga.resource.persistence.ResourceWorkflowStore.number;
import static auriga.resource.web.ResourceBody.*;

import auriga.common.error.*;
import auriga.resource.persistence.ResourceWorkflowStore;
import java.util.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Taxonomy changes are serialized per tenant, including approvals that actually assign categories.
 */
final class CatalogTaxonomy {
  private final ResourceWorkflowStore db;
  private final CatalogWorkflow catalog;
  private final ResourceOperations operations;
  final CatalogVocabulary vocabulary;
  private final long revision;

  CatalogTaxonomy(
      ResourceWorkflowStore db, CatalogWorkflow catalog, ResourceOperations operations) {
    this.db = db;
    this.catalog = catalog;
    this.operations = operations;
    var rows =
        db.rows(
            "SELECT revision,vocabulary FROM resource.catalog_taxonomy WHERE tenant_id=:tenant",
            db.args());
    revision = rows.isEmpty() ? 1 : number(rows.getFirst(), "revision");
    vocabulary = new CatalogVocabulary(rows.isEmpty() ? null : json(rows.getFirst(), "vocabulary"));
  }

  private void advance() {
    db.update(
        """
        INSERT INTO resource.catalog_taxonomy(tenant_id,revision,vocabulary)
        VALUES(:tenant,:revision,CAST(:vocabulary AS jsonb))
        ON CONFLICT(tenant_id) DO UPDATE SET revision=EXCLUDED.revision,vocabulary=EXCLUDED.vocabulary
        """,
        db.args("revision", revision + 1, "vocabulary", vocabulary.data.toString()));
  }

  static void lock(ResourceWorkflowStore db) {
    db.lock("catalog/taxonomy");
  }

  // The administrative projection must never expose an author's unsubmitted draft.
  private static final String GOVERNED =
      """
    JOIN LATERAL (
      SELECT v.manifest FROM resource.catalog_version v
      WHERE v.tenant_id=p.tenant_id AND v.package_id=p.id
        AND (v.state IN ('published','deprecated','pending_review','approved')
          OR (v.state='withdrawn' AND v.release_sequence IS NOT NULL))
      ORDER BY (v.id=p.default_version_id) DESC, v.id DESC LIMIT 1
    ) shown ON true
    WHERE p.tenant_id=:tenant AND p.kind IN ('plugin','skill')
    """;

  ObjectNode snapshot(ResourceAccess.Reader reader) {
    var result = vocabulary.data.deepCopy().put("revision", revision);
    var items = result.putArray("packages");
    for (var row :
        db.rows(
            """
         SELECT p.id,p.name,p.kind,p.category_ids,
                shown.manifest->'localizedTags' AS localized,
                coalesce(shown.manifest->p.kind->'tags',shown.manifest->'tags') AS legacy
         FROM resource.catalog_package p
         """
                + GOVERNED
                + catalog.visible(reader)
                + " ORDER BY p.kind,p.name",
            catalog.args(reader))) {
      var pack = items.addObject();
      for (String field : List.of("id", "name", "kind")) pack.put(field, row.get(field).toString());
      pack.set("categoryIds", json(row, "category_ids"));
      var source = JSON.createObjectNode();
      source.set("localizedTags", json(row, "localized"));
      source.set("tags", json(row, "legacy"));
      pack.set("localizedTags", CatalogVocabulary.rawTags(source, row.get("kind").toString()));
    }
    return result;
  }

  void update(ResourceAccess.Reader reader, ObjectNode body, String etag) {
    ResourceOperations.match(etag, revision);
    String action = text(body, "action", 20);
    switch (action) {
      case "saveCategory" -> {
        vocabulary.save(body, true);
        if (body.has("id") && !body.path("enabled").asBoolean()) {
          if (!db.rows(
                  """
            SELECT 1 FROM resource.catalog_package WHERE tenant_id=:tenant AND category_ids @> jsonb_build_array(CAST(:id AS text))
            UNION ALL
            SELECT 1 FROM resource.catalog_review WHERE tenant_id=:tenant AND status='pending'
              AND proposed_categories @> jsonb_build_array(CAST(:id AS text)) LIMIT 1
            """,
                  db.args("id", body.path("id").asString()))
              .isEmpty()) throw conflict();
        }
      }
      case "mergeCategory" -> {
        vocabulary.merge(body, true);
        mergeCategories(body.path("id").asString(), body.path("targetId").asString());
      }
      case "saveTag" -> vocabulary.save(body, false);
      case "mergeTag" -> vocabulary.merge(body, false);
      case "assign" -> assign(reader, body);
      default -> throw invalid();
    }
    advance();
    operations.recorded(reader, "resource.taxonomy.update", reader.tenant(), action);
  }

  private void assign(ResourceAccess.Reader reader, ObjectNode body) {
    CatalogVocabulary.fields(body, "action", "packageIds", "categoryIds");
    var list = body.path("packageIds");
    if (!list.isArray() || list.isEmpty() || list.size() > 500) throw invalid();
    var ids = new TreeSet<UUID>();
    for (var item : list) {
      UUID packageId = uuid(JSON.createObjectNode().set("id", item), "id");
      if (!ids.add(packageId)) throw invalid();
    }
    var categories = body.path("categoryIds");
    vocabulary.validateCategories(categories);
    var args = catalog.args(reader, "ids", ids, "categories", categories.toString());
    if (db.rows(
                "SELECT p.id FROM resource.catalog_package p "
                    + GOVERNED
                    + catalog.visible(reader)
                    + " AND p.id IN (:ids) ORDER BY p.id FOR UPDATE OF p",
                args)
            .size()
        != ids.size()) throw new AurigaException(CommonErrors.NOT_FOUND);
    if (db.update(
            """
        UPDATE resource.catalog_package SET category_ids=CAST(:categories AS jsonb)
        WHERE tenant_id=:tenant AND id IN (:ids)
        """,
            args)
        != ids.size()) throw conflict();
    invalidateReviews(ids, null);
    for (var item : ids)
      operations.recorded(reader, "resource.taxonomy.assign", item, categories.toString());
  }

  // Both pending and approved-but-unpublished versions still accept decisions.
  // Package locks always precede review locks, including in review() and cancelSubmission().
  private void invalidateReviews(Collection<UUID> packages, UUID completing) {
    db.update(
        """
        UPDATE resource.catalog_review r SET revision=r.revision+1, proposed_categories=NULL
        FROM resource.catalog_version v
        WHERE r.tenant_id=:tenant AND r.package_id IN (:ids)
          AND r.id IS DISTINCT FROM CAST(:completing AS uuid)
          AND v.tenant_id=r.tenant_id AND v.package_id=r.package_id
          AND v.id=r.version_id AND v.review_id=r.id AND v.state IN ('pending_review','approved')
        """,
        db.args("ids", packages, "completing", completing));
  }

  private void mergeCategories(String source, String target) {
    var args = db.args("source", source, "target", target);
    // Keep the primary position when both source and destination are already on the same package.
    var changed =
        db.rows(
            """
        UPDATE resource.catalog_package p SET category_ids=(
          SELECT jsonb_agg(mapped ORDER BY first_pos) FROM (
            SELECT CASE WHEN val=:source THEN :target ELSE val END mapped,min(pos) first_pos
            FROM jsonb_array_elements_text(p.category_ids) WITH ORDINALITY AS t(val,pos) GROUP BY 1
          ) merged)
        WHERE p.tenant_id=:tenant AND p.category_ids @> jsonb_build_array(CAST(:source AS text))
        RETURNING p.id
        """,
            args);
    if (!changed.isEmpty())
      invalidateReviews(changed.stream().map(row -> (UUID) row.get("id")).toList(), null);
    // A proposed category can also be merged before it has ever been applied to a package.
    db.update(
        """
        UPDATE resource.catalog_review SET revision=revision+1, proposed_categories=NULL
        WHERE tenant_id=:tenant AND status='pending'
          AND proposed_categories @> jsonb_build_array(CAST(:source AS text))
        """,
        args);
  }

  void classifyReview(
      ResourceAccess.Reader reader, Map<String, Object> review, JsonNode proposed, String status) {
    if (proposed.isNull() || "rejected".equals(status)) return;
    vocabulary.validateCategories(proposed);
    UUID pkg = (UUID) review.get("package_id");
    var args = db.args("id", review.get("id"), "p", pkg, "categories", proposed.toString());
    if ("pending".equals(status)) {
      db.update(
          """
        UPDATE resource.catalog_review SET proposed_categories=CAST(:categories AS jsonb) WHERE tenant_id=:tenant AND id=:id
        """,
          args);
      return;
    }
    if (db.update(
            """
        UPDATE resource.catalog_package SET category_ids=CAST(:categories AS jsonb)
        WHERE tenant_id=:tenant AND id=:p AND kind IN ('plugin','skill')
        AND category_ids<>CAST(:categories AS jsonb)
        """,
            args)
        > 0) {
      invalidateReviews(List.of(pkg), (UUID) review.get("id"));
      advance();
      operations.recorded(reader, "resource.taxonomy.assign", pkg, proposed.toString());
    }
  }

  void options(ObjectNode page, String where, Map<String, Object> args) {
    var counts = new HashMap<String, Long>();
    var downloads = new HashMap<String, Long>();
    var stars = new HashMap<String, Long>();
    for (var row :
        db.rows(
            """
        SELECT c.id, count(*) AS total, sum(mc.download_count) AS downloads, sum(mc.star_count) AS stars
        FROM resource.catalog_package p
        JOIN resource.catalog_market_count mc ON mc.tenant_id=p.tenant_id AND mc.package_id=p.id
        CROSS JOIN LATERAL jsonb_array_elements_text(p.category_ids) c(id)
        """
                + where
                + " GROUP BY c.id",
            args)) {
      var id = row.get("id").toString();
      counts.put(id, number(row, "total"));
      downloads.put(id, number(row, "downloads"));
      stars.put(id, number(row, "stars"));
    }
    var options = page.putArray("categoryOptions");
    vocabulary.categories.values().stream()
        .filter(category -> category.path("enabled").asBoolean())
        .sorted(
            Comparator.<ObjectNode>comparingLong(
                    c -> downloads.getOrDefault(c.path("id").asString(), 0L))
                .reversed()
                .thenComparing(
                    Comparator.<ObjectNode>comparingLong(
                            c -> stars.getOrDefault(c.path("id").asString(), 0L))
                        .reversed())
                .thenComparingInt(c -> c.path("sort").asInt())
                .thenComparing(c -> c.path("id").asString()))
        .forEach(
            c ->
                options.add(
                    CatalogVocabulary.category(c)
                        .put("count", counts.getOrDefault(c.path("id").asString(), 0L))));
  }
}
