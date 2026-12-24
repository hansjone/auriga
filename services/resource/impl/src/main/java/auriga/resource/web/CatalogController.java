package auriga.resource.web;

import static auriga.resource.web.ResourceBody.*;

import auriga.common.security.*;
import auriga.resource.app.*;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.DigestOutputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.core.io.InputStreamResource;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/resource/v1")
@ConditionalOnExpression(
    "${auriga.services.resource.enabled:true} && ('${auriga.service.schema:}' == 'resource' || ${auriga.platform.combined:false})")
public class CatalogController {
  private final CatalogWorkflow workflow;

  public CatalogController(CatalogWorkflow workflow) {
    this.workflow = workflow;
  }

  private static AurigaPrincipal actor() {
    return ResourceWorkflowController.actor();
  }

  private static ResponseEntity<JsonNode> response(JsonNode n, int status) {
    return ResourceWorkflowController.response(n, status);
  }

  @GetMapping("/catalog/packages")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> list(
      @RequestParam(required = false) String kind,
      @RequestParam(defaultValue = "50") int limit,
      @RequestParam(required = false) String cursor,
      @RequestParam(required = false) Integer page,
      @RequestParam(required = false) String search,
      @RequestParam(required = false) String sort,
      @RequestParam(required = false) String tag,
      @RequestParam(required = false) String tagLocale,
      @RequestParam(defaultValue = "false") boolean includeArchived,
      @RequestParam(defaultValue = "false") boolean includeDownloadCount,
      @RequestParam(defaultValue = "false") boolean includeCategories,
      HttpServletRequest request) {
    var current = actor();
    var requested = request.getParameterValues("includeInstallAccess");
    if (requested != null
        && (requested.length != 1 || !Set.of("true", "false").contains(requested[0])))
      throw invalid();
    boolean includeAccess = requested != null && requested[0].equals("true");
    var categories = request.getParameterValues("category");
    if (categories != null && categories.length != 1) throw invalid();
    var body =
        workflow.list(
            current,
            null,
            kind,
            limit,
            cursor,
            null,
            page,
            search,
            sort,
            includeArchived,
            tag,
            tagLocale,
            includeDownloadCount,
            categories == null ? null : categories[0],
            includeCategories,
            includeAccess);
    var validators = request.getHeaders(HttpHeaders.IF_NONE_MATCH);
    // Spring MVC handles the ordinary weak tag comparison. A lone wildcard matches any
    // authorized representation, including an empty list.
    boolean wildcard =
        validators.hasMoreElements()
            && validators.nextElement().matches("[ \t]*\\*[ \t]*")
            && !validators.hasMoreElements();
    var response =
        ResponseEntity.status(wildcard ? HttpStatus.NOT_MODIFIED : HttpStatus.OK)
            .cacheControl(CacheControl.noStore())
            .eTag(marketEtag(current, body));
    return wildcard ? response.build() : response.body(body);
  }

  private static String marketEtag(AurigaPrincipal current, JsonNode body) {
    try {
      var digest = MessageDigest.getInstance("SHA-256");
      digest.update(
          (current.tenantId() + "/" + current.subject() + "\n").getBytes(StandardCharsets.UTF_8));
      try (var out = new DigestOutputStream(OutputStream.nullOutputStream(), digest)) {
        JSON.writeValue(out, body);
      }
      return "W/\"" + HexFormat.of().formatHex(digest.digest()) + "\"";
    } catch (NoSuchAlgorithmException | IOException e) {
      throw new IllegalStateException(e);
    }
  }

  @PostMapping("/catalog/packages")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> create(HttpServletRequest r) {
    var current = actor();
    workflow.requireSubmissionAccess(current, ResourceAccess.UPLOAD, false);
    return response(
        workflow.create(
            current,
            read(
                r,
                Set.of("name", "kind", "visibility", "groupIds"),
                Set.of("name", "kind", "visibility")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        201);
  }

  @GetMapping("/catalog/packages/{p}")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> detail(
      @PathVariable UUID p, @RequestParam(defaultValue = "false") boolean includeDownloadCount) {
    return response(workflow.packageDetail(actor(), p, includeDownloadCount), 200);
  }

  @PatchMapping("/catalog/packages/{p}")
  @RequiresRecentStepUp
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> updatePackage(@PathVariable UUID p, HttpServletRequest r) {
    return response(
        workflow.updatePackage(
            actor(),
            p,
            read(r, Set.of("visibility", "groupIds", "enabled", "defaultVersionId"), Set.of()),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        200);
  }

  @DeleteMapping("/catalog/packages/{p}")
  @AuthenticatedOnly
  public ResponseEntity<Void> deletePackage(@PathVariable UUID p, HttpServletRequest r) {
    workflow.deletePackage(actor(), p, header(r, "Idempotency-Key"), header(r, "If-Match"));
    return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
  }

  @PostMapping("/admin/catalog/packages/{p}/archive")
  @RequiresPermission("resource.versions.publish")
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> archivePackage(@PathVariable UUID p, HttpServletRequest r) {
    return response(
        workflow.archivePackage(
            actor(),
            p,
            read(r, Set.of("reason", "cascade"), Set.of("reason")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        200);
  }

  @GetMapping("/admin/catalog/packages/{p}/purge")
  @RequiresPermission("resource.versions.publish")
  public ResponseEntity<JsonNode> purgePreview(@PathVariable UUID p) {
    return cleanupResponse(workflow.purgePreview(actor(), p));
  }

  @PostMapping("/admin/catalog/packages/{p}/purge")
  @RequiresPermission("resource.versions.publish")
  public ResponseEntity<JsonNode> purge(@PathVariable UUID p, HttpServletRequest request) {
    var fields = Set.of("name", "token");
    var body = read(request, fields, fields);
    var result =
        workflow.purge(
            actor(), p, body, header(request, "Idempotency-Key"), header(request, "If-Match"));
    return ResponseEntity.ok()
        .cacheControl(CacheControl.noStore())
        .eTag(body.path("token").asString())
        .body(result);
  }

  @GetMapping("/admin/catalog/packages/{p}/cleanup")
  @RequiresPermission("resource.versions.publish")
  public ResponseEntity<JsonNode> cleanupPreview(@PathVariable UUID p) {
    return cleanupResponse(workflow.cleanupPreview(actor(), p));
  }

  @PostMapping("/admin/catalog/packages/{p}/cleanup")
  @RequiresPermission("resource.versions.publish")
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> cleanup(@PathVariable UUID p, HttpServletRequest request) {
    var fields = Set.of("ids", "token");
    return cleanupResponse(
        workflow.cleanup(
            actor(),
            p,
            read(request, fields, fields),
            header(request, "Idempotency-Key"),
            header(request, "If-Match")));
  }

  private static ResponseEntity<JsonNode> cleanupResponse(JsonNode result) {
    return ResponseEntity.ok()
        .cacheControl(CacheControl.noStore())
        .eTag(result.path("token").asString())
        .body(result);
  }

  @GetMapping("/admin/catalog/packages/{p}/impact")
  @RequiresPermission(ResourceAccess.READ)
  public ResponseEntity<JsonNode> impact(
      @PathVariable UUID p, @RequestParam(required = false) UUID versionId) {
    return response(workflow.impact(actor(), p, versionId), 200);
  }

  @PostMapping("/catalog/packages/{p}/star")
  @RequiresPermission(ResourceAccess.READ)
  public ResponseEntity<JsonNode> star(@PathVariable UUID p, HttpServletRequest r) {
    var body = read(r, Set.of("starred"), Set.of("starred"));
    return response(workflow.star(actor(), p, body, header(r, "Idempotency-Key")), 200);
  }

  @GetMapping("/catalog/packages/{p}/versions")
  @RequiresPermission(ResourceAccess.READ)
  public ResponseEntity<JsonNode> versions(
      @PathVariable UUID p,
      @RequestParam(defaultValue = "50") int limit,
      @RequestParam(required = false) String cursor) {
    return response(workflow.list(actor(), p, null, limit, cursor, null), 200);
  }

  @GetMapping("/catalog/packages/{p}/versions/{v}")
  @RequiresPermission(ResourceAccess.READ)
  public ResponseEntity<JsonNode> version(@PathVariable UUID p, @PathVariable UUID v) {
    return response(workflow.detail(actor(), p, v, false), 200);
  }

  @DeleteMapping("/catalog/packages/{p}/versions/{v}")
  @AuthenticatedOnly
  public ResponseEntity<Void> deleteVersion(
      @PathVariable UUID p, @PathVariable UUID v, HttpServletRequest r) {
    workflow.deleteVersion(actor(), p, v, header(r, "Idempotency-Key"), header(r, "If-Match"));
    return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
  }

  @PostMapping("/catalog/packages/{p}/versions/{v}/submissions/cancel")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> cancelSubmission(
      @PathVariable UUID p, @PathVariable UUID v, HttpServletRequest r) {
    var current = actor();
    workflow.requireSubmissionAccess(current, "resource.versions.submit", true);
    return response(
        workflow.cancelSubmission(
            current,
            p,
            v,
            read(r, Set.of("reason"), Set.of("reason")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        200);
  }

  @PostMapping("/admin/catalog/packages/{p}/versions/{v}/deprecations")
  @RequiresPermission("resource.versions.publish")
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> deprecate(
      @PathVariable UUID p, @PathVariable UUID v, HttpServletRequest r) {
    return response(
        workflow.deprecate(
            actor(),
            p,
            v,
            read(r, Set.of("reason"), Set.of("reason")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        200);
  }

  @PostMapping(value = "/catalog/packages/{p}/versions", consumes = "multipart/form-data")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> upload(@PathVariable UUID p, HttpServletRequest r) {
    var current = actor();
    workflow.requireSubmissionAccess(current, ResourceAccess.UPLOAD, true);
    var streams = new ArrayList<java.io.InputStream>();
    try {
      var parts = r.getParts();
      if (parts.size() > 34
          || parts.stream().filter(x -> x.getName().equals("metadata")).count() != 1
          || parts.stream().filter(x -> x.getName().equals("manifest")).count() != 1
          || parts.stream()
              .anyMatch(x -> !Set.of("metadata", "manifest", "artifacts").contains(x.getName())))
        throw invalid();
      var metadata = r.getPart("metadata");
      var body =
          parse(
              metadata.getInputStream().readNBytes(131073),
              131072,
              Set.of("version", "expectedDigest", "changeNotes"),
              Set.of("version", "expectedDigest"));
      if (body.has("changeNotes")) text(body, "changeNotes", 4096);
      byte[] manifest = r.getPart("manifest").getInputStream().readNBytes(262145);
      for (var part : parts)
        if (part.getName().equals("artifacts")) streams.add(part.getInputStream());
      return response(
          workflow.upload(
              current,
              p,
              body,
              manifest,
              streams,
              header(r, "Idempotency-Key"),
              header(r, "If-Match")),
          201);
    } catch (java.io.IOException | jakarta.servlet.ServletException e) {
      throw invalid();
    } finally {
      for (var in : streams)
        try {
          in.close();
        } catch (java.io.IOException e) {
          /* continue closing */
        }
    }
  }

  @PostMapping("/catalog/packages/{p}/versions/{v}/submissions")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> submit(
      @PathVariable UUID p, @PathVariable UUID v, HttpServletRequest r) {
    var current = actor();
    workflow.requireSubmissionAccess(current, "resource.versions.submit", true);
    return response(
        workflow.submit(
            current,
            p,
            v,
            read(r, Set.of("reason"), Set.of("reason")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        201);
  }

  @GetMapping("/admin/catalog/taxonomy")
  @AuthenticatedOnly
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> taxonomy() {
    return response(workflow.taxonomy(actor()), 200);
  }

  @PostMapping("/admin/catalog/taxonomy")
  @RequiresPermission("resource.versions.publish")
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> updateTaxonomy(HttpServletRequest request) {
    return response(
        workflow.updateTaxonomy(
            actor(),
            read(
                request,
                Set.of(
                    "action",
                    "id",
                    "targetId",
                    "zh",
                    "en",
                    "icon",
                    "sort",
                    "enabled",
                    "aliases",
                    "packageIds",
                    "categoryIds"),
                Set.of("action")),
            header(request, "Idempotency-Key"),
            header(request, "If-Match")),
        200);
  }

  @GetMapping("/admin/catalog/review")
  @RequiresPermission("resource.versions.review")
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> reviews(
      @RequestParam(required = false) String kind,
      @RequestParam(defaultValue = "50") int limit,
      @RequestParam(required = false) String cursor) {
    return response(
        workflow.list(actor(), null, kind, limit, cursor, "review", null, null, null), 200);
  }

  @GetMapping("/admin/catalog/published")
  @RequiresPermission("resource.versions.publish")
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> published(
      @RequestParam(required = false) String kind,
      @RequestParam(defaultValue = "50") int limit,
      @RequestParam(required = false) String cursor) {
    return response(
        workflow.list(actor(), null, kind, limit, cursor, "published", null, null, null), 200);
  }

  @GetMapping("/admin/catalog/reviews/{id}")
  @RequiresPermission("resource.versions.review")
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> review(@PathVariable UUID id) {
    return response(workflow.reviewDetail(actor(), id), 200);
  }

  @PostMapping("/admin/catalog/reviews/{id}/decisions")
  @RequiresPermission("resource.versions.review")
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> decide(@PathVariable UUID id, HttpServletRequest r) {
    return response(
        workflow.decide(
            actor(),
            id,
            read(
                r,
                Set.of(
                    "decision",
                    "reason",
                    "versionRevision",
                    "digest",
                    "role",
                    "riskLevel",
                    "categoryIds"),
                Set.of("decision", "reason", "versionRevision", "digest", "role")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        200);
  }

  @PostMapping("/admin/catalog/packages/{p}/versions/{v}/publications")
  @RequiresPermission("resource.versions.publish")
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> publish(
      @PathVariable UUID p, @PathVariable UUID v, HttpServletRequest r) {
    return response(
        workflow.publish(
            actor(),
            p,
            v,
            read(r, Set.of("reason"), Set.of("reason")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        201);
  }

  @PostMapping("/admin/catalog/packages/{p}/versions/{v}/withdrawals")
  @RequiresPermission("resource.versions.publish")
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> withdraw(
      @PathVariable UUID p, @PathVariable UUID v, HttpServletRequest r) {
    return response(
        workflow.withdraw(
            actor(),
            p,
            v,
            read(r, Set.of("mode", "reason", "fallbackVersionId"), Set.of("mode", "reason")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        200);
  }

  // Desktop governance routes: reachable through portal/device edge without relaxing /admin/**
  // isolation. Every endpoint enforces live desktop session + live Org review/publish permissions.
  @GetMapping("/catalog/governance/review")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governanceReviews(
      @RequestParam(required = false) String kind,
      @RequestParam(defaultValue = "50") int limit,
      @RequestParam(required = false) String cursor) {
    return response(
        workflow.list(actor(), null, kind, limit, cursor, "review", null, null, null), 200);
  }

  @GetMapping("/catalog/governance/published")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governancePublished(
      @RequestParam(required = false) String kind,
      @RequestParam(defaultValue = "50") int limit,
      @RequestParam(required = false) String cursor) {
    return response(
        workflow.list(actor(), null, kind, limit, cursor, "published", null, null, null), 200);
  }

  @GetMapping("/catalog/governance/reviews/{id}")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governanceReview(@PathVariable UUID id) {
    return response(workflow.reviewDetail(actor(), id), 200);
  }

  @PostMapping("/catalog/governance/reviews/{id}/decisions")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governanceDecide(@PathVariable UUID id, HttpServletRequest r) {
    return response(
        workflow.decide(
            actor(),
            id,
            read(
                r,
                Set.of(
                    "decision",
                    "reason",
                    "versionRevision",
                    "digest",
                    "role",
                    "riskLevel",
                    "categoryIds"),
                Set.of("decision", "reason", "versionRevision", "digest", "role")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        200);
  }

  @GetMapping("/catalog/governance/taxonomy")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governanceTaxonomy() {
    return response(workflow.taxonomy(actor()), 200);
  }

  @GetMapping("/catalog/governance/packages/{p}")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governancePackage(@PathVariable UUID p) {
    return response(workflow.governancePackage(actor(), p), 200);
  }

  @GetMapping("/catalog/governance/packages/{p}/versions/{v}")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governanceVersion(@PathVariable UUID p, @PathVariable UUID v) {
    return response(workflow.governanceVersion(actor(), p, v), 200);
  }

  @PostMapping("/catalog/governance/packages/{p}/versions/{v}/publications")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governancePublish(
      @PathVariable UUID p, @PathVariable UUID v, HttpServletRequest r) {
    return response(
        workflow.publish(
            actor(),
            p,
            v,
            read(r, Set.of("reason"), Set.of("reason")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        201);
  }

  @PostMapping("/catalog/governance/packages/{p}/versions/{v}/deprecations")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governanceDeprecate(
      @PathVariable UUID p, @PathVariable UUID v, HttpServletRequest r) {
    return response(
        workflow.deprecate(
            actor(),
            p,
            v,
            read(r, Set.of("reason"), Set.of("reason")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        200);
  }

  @PostMapping("/catalog/governance/packages/{p}/versions/{v}/withdrawals")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governanceWithdraw(
      @PathVariable UUID p, @PathVariable UUID v, HttpServletRequest r) {
    return response(
        workflow.withdraw(
            actor(),
            p,
            v,
            read(r, Set.of("mode", "reason", "fallbackVersionId"), Set.of("mode", "reason")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        200);
  }

  @PostMapping("/catalog/governance/packages/{p}/archive")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governanceArchive(@PathVariable UUID p, HttpServletRequest r) {
    return response(
        workflow.archivePackage(
            actor(),
            p,
            read(r, Set.of("reason", "cascade"), Set.of("reason")),
            header(r, "Idempotency-Key"),
            header(r, "If-Match")),
        200);
  }

  @GetMapping("/catalog/governance/packages/{p}/impact")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governanceImpact(
      @PathVariable UUID p, @RequestParam(required = false) UUID versionId) {
    return response(workflow.impact(actor(), p, versionId), 200);
  }

  @GetMapping("/catalog/governance/packages/{p}/cleanup")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governanceCleanupPreview(@PathVariable UUID p) {
    return cleanupResponse(workflow.cleanupPreview(actor(), p));
  }

  @PostMapping("/catalog/governance/packages/{p}/cleanup")
  @AuthenticatedOnly
  public ResponseEntity<JsonNode> governanceCleanup(
      @PathVariable UUID p, HttpServletRequest request) {
    var fields = Set.of("ids", "token");
    return cleanupResponse(
        workflow.cleanup(
            actor(),
            p,
            read(request, fields, fields),
            header(request, "Idempotency-Key"),
            header(request, "If-Match")));
  }

  @GetMapping("/catalog/packages/{p}/versions/{v}/manifest")
  @RequiresPermission(ResourceAccess.READ)
  public ResponseEntity<InputStreamResource> manifest(
      @PathVariable UUID p, @PathVariable UUID v, HttpServletRequest r) {
    return content(p, v, null, r);
  }

  @GetMapping("/catalog/packages/{p}/versions/{v}/artifacts/{id}")
  @RequiresPermission(ResourceAccess.READ)
  public ResponseEntity<InputStreamResource> artifact(
      @PathVariable UUID p, @PathVariable UUID v, @PathVariable String id, HttpServletRequest r) {
    return content(p, v, id, r);
  }

  private ResponseEntity<InputStreamResource> content(
      UUID p, UUID v, String id, HttpServletRequest r) {
    return ResponseEntity.ok()
        .cacheControl(CacheControl.noStore())
        .contentType(id == null ? MediaType.APPLICATION_JSON : MediaType.APPLICATION_OCTET_STREAM)
        .header("X-Content-Type-Options", "nosniff")
        .body(
            new InputStreamResource(
                workflow.download(actor(), p, v, id, r.getHeader("Range") != null)));
  }
}
