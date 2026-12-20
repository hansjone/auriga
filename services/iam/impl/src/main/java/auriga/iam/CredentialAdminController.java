package auriga.iam;

import auriga.common.security.*;
import java.time.Clock;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.node.ObjectNode;

@RestController
@org.springframework.boot.autoconfigure.condition.ConditionalOnExpression(
    "${auriga.services.iam.enabled:true}")
@org.springframework.boot.autoconfigure.condition.ConditionalOnProperty(
    prefix = "auriga.iam",
    name = "issuer")
@RequestMapping("/api/iam/v1/admin/credentials")
@AdminOnly
@RequiresPermission("iam.credentials.read")
public class CredentialAdminController {
  private final CredentialInventory inventory;

  public CredentialAdminController(
      IamStore store,
      Clock clock,
      org.springframework.beans.factory.ObjectProvider<auriga.iam.api.CredentialMetadataSource>
          sources,
      auriga.iam.api.CredentialInstallationScope installation) {
    inventory =
        new CredentialInventory(store, clock, () -> sources.orderedStream().toList(), installation);
  }

  @GetMapping
  public ObjectNode list(
      @RequestParam(required = false) String type,
      @RequestParam(required = false) String status,
      @RequestParam(defaultValue = "false") boolean expiringSoon) {
    return inventory.list(type, status, expiringSoon);
  }
}
