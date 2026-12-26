package auriga.org;

import auriga.common.security.AuthenticatedOnly;
import auriga.common.security.PublicEndpoint;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.node.ObjectNode;

@RestController
@ConditionalOnExpression(
    "${auriga.services.org.enabled:true} && ('${auriga.service.schema:}' == 'org' || ${auriga.platform.combined:false})")
@RequestMapping("/api/org/v1")
public class OrgPortalController {
  private final OrgService org;

  public OrgPortalController(OrgService org) {
    this.org = org;
  }

  @GetMapping("/me")
  @AuthenticatedOnly
  public ObjectNode me() {
    return org.me();
  }

  @GetMapping("/me/quota")
  @AuthenticatedOnly
  public ObjectNode myQuota() {
    return org.myQuota();
  }

  @GetMapping("/tenant")
  @AuthenticatedOnly
  public ResponseEntity<ObjectNode> tenant() {
    ObjectNode tenant = org.tenantJson(org.getTenant());
    return ResponseEntity.ok().eTag(OrgService.tenantEtag(tenant)).body(tenant);
  }

  @GetMapping("/invitations/preview/{code}")
  @PublicEndpoint
  public ObjectNode preview(@PathVariable String code) {
    return org.previewInvitation(code);
  }
}
