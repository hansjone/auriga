package auriga.iam;

import auriga.common.context.TenantContext;
import auriga.common.security.AdminOnly;
import auriga.common.security.RequiresPermission;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.node.ObjectNode;

@RestController
@ConditionalOnExpression("${auriga.services.iam.enabled:true}")
@ConditionalOnProperty(prefix = "auriga.iam", name = "issuer")
@RequestMapping("/api/iam/v1/admin/network")
@AdminOnly
public class IamAdminNetworkController {
  private final IamNetworkAuthority authority;

  public IamAdminNetworkController(IamNetworkAuthority authority) {
    this.authority = authority;
  }

  @PostMapping("/realm")
  @RequiresPermission("iam.network.manage")
  public ObjectNode prepareRealm(HttpServletResponse response) {
    response.setHeader("Cache-Control", "no-store");
    return Json.object(
        "tenant", TenantContext.require().toString(), "realm", authority.prepareRealm());
  }
}
