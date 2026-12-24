package auriga.resource.web;

import static auriga.resource.web.ResourceBody.*;
import static auriga.resource.web.ResourceWorkflowController.actor;
import static auriga.resource.web.ResourceWorkflowController.response;

import auriga.common.security.*;
import auriga.resource.app.*;
import jakarta.servlet.http.HttpServletRequest;
import java.util.*;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/resource/v1")
@ConditionalOnExpression(
    "${auriga.services.resource.enabled:true} && ('${auriga.service.schema:}' == 'resource' || ${auriga.platform.combined:false})")
public class CatalogInstallController {
  private final CatalogInstallAccess installs;

  public CatalogInstallController(CatalogWorkflow catalog) {
    this.installs = catalog.installAccess();
  }

  @GetMapping("/admin/catalog/packages/{packageId}/install-policy")
  @RequiresPermission(CatalogInstallAccess.MANAGE)
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> policy(@PathVariable UUID packageId) {
    return response(installs.policy(actor(), packageId), 200);
  }

  @PutMapping("/admin/catalog/packages/{packageId}/install-policy")
  @RequiresPermission(CatalogInstallAccess.MANAGE)
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> put(@PathVariable UUID packageId, HttpServletRequest request) {
    var fields = Set.of("scope", "groupIds", "memberIds", "requestable");
    return response(
        installs.put(
            actor(),
            packageId,
            read(request, fields, fields),
            header(request, "Idempotency-Key"),
            header(request, "If-Match")),
        200);
  }

  @PostMapping("/catalog/packages/{packageId}/install-requests")
  @RequiresPermission(ResourceAccess.READ)
  public ResponseEntity<JsonNode> request(
      @PathVariable UUID packageId, HttpServletRequest request) {
    return response(
        installs.request(
            actor(),
            packageId,
            read(request, Set.of("reason"), Set.of("reason")),
            header(request, "Idempotency-Key")),
        200);
  }

  @GetMapping("/admin/catalog/install-requests")
  @RequiresPermission(CatalogInstallAccess.MANAGE)
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> requests(
      @RequestParam(required = false) String status,
      @RequestParam(required = false) UUID packageId,
      @RequestParam(defaultValue = "50") int limit,
      @RequestParam(required = false) String cursor) {
    return response(installs.requests(actor(), status, packageId, limit, cursor), 200);
  }

  @PostMapping("/admin/catalog/install-requests/{requestId}/decisions")
  @RequiresPermission(CatalogInstallAccess.MANAGE)
  @RequiresRecentStepUp
  public ResponseEntity<JsonNode> decide(@PathVariable UUID requestId, HttpServletRequest request) {
    return response(
        installs.decide(
            actor(),
            requestId,
            read(request, Set.of("decision", "reason", "expiresAt"), Set.of("decision", "reason")),
            header(request, "Idempotency-Key"),
            header(request, "If-Match")),
        200);
  }
}
