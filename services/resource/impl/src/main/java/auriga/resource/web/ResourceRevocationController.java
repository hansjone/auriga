package auriga.resource.web;

import auriga.common.security.RequiresPermission;
import auriga.resource.app.ResourceMemberDelivery;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@ConditionalOnExpression(
    "${auriga.services.resource.enabled:true} && ('${auriga.service.schema:}' == 'resource' || ${auriga.platform.combined:false})")
public class ResourceRevocationController {
  private final ResourceMemberDelivery delivery;

  public ResourceRevocationController(ResourceMemberDelivery delivery) {
    this.delivery = delivery;
  }

  @GetMapping("/api/resource/v1/revocations")
  @RequiresPermission("resource.packages.read")
  public ResponseEntity<JsonNode> get() {
    return ResourceWorkflowController.response(
        delivery.revocationDocument(ResourceWorkflowController.actor()), 200);
  }
}
