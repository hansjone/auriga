package auriga.iam;

import auriga.common.security.AuthenticatedOnly;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.env.Environment;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.node.ObjectNode;

@RestController
@ConditionalOnExpression("${auriga.services.iam.enabled:true}")
@ConditionalOnProperty(prefix = "auriga.iam", name = "issuer")
@RequestMapping("/api/iam/v1/network")
public class IamNetworkConfigurationController {
  private final IamNetworkAuthority authority;
  private final IamNetworkClient client;
  private final IamDeviceNetworkInstallation installation;

  public IamNetworkConfigurationController(
      IamNetworkAuthority authority, IamNetworkClient client, Environment environment) {
    this.authority = authority;
    this.client = client;
    this.installation = new IamDeviceNetworkInstallation(environment);
  }

  @GetMapping("/config")
  @AuthenticatedOnly
  public ObjectNode configuration(HttpServletRequest request, HttpServletResponse response) {
    IamNetworkClientController.noStore(response);
    String access = IamNetworkClientController.bearer(request);
    client.limit();
    return installation.read(authority.configurationScope(access));
  }
}
