package auriga.ops.runtime;

import auriga.common.error.*;
import auriga.common.security.*;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.node.ObjectNode;

@RestController
@org.springframework.boot.autoconfigure.condition.ConditionalOnExpression(
    "${auriga.ops.runtime.enabled:false}")
@AdminOnly
@RequestMapping("/api/workspace/v1/admin/ops/inventory")
public class OpsInventoryController {
  private final OpsRuntimeService service;

  public OpsInventoryController(OpsRuntimeService service) {
    this.service = service;
  }

  public static AurigaPrincipal actor() {
    return AuthorizationRules.currentPrincipal()
        .orElseThrow(() -> new AurigaException(CommonErrors.UNAUTHENTICATED));
  }

  @GetMapping
  @ResponseBody
  @RequiresPermission("ops.inventory.read")
  public ObjectNode status() {
    return service.status(actor());
  }
}
