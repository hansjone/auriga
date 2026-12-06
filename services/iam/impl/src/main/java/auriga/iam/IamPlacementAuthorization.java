package auriga.iam;

import auriga.common.context.TenantContext;
import auriga.common.security.*;
import auriga.iam.api.*;

/** No cached JWT permission or timestamp can replace the current IAM session and role state. */
final class IamPlacementAuthorization implements PlacementAuthorization {
  private final IamStore store;
  private final SessionManager sessions;
  private final PermissionResolver permissions;
  private final CredentialInstallationScope installation;

  IamPlacementAuthorization(
      IamStore store,
      SessionManager sessions,
      PermissionResolver permissions,
      CredentialInstallationScope installation) {
    this.store = store;
    this.sessions = sessions;
    this.permissions = permissions;
    this.installation = installation;
  }

  public void requireRead() {
    require("workspace.placements.read", false);
  }

  public void requireWrite() {
    require("workspace.placements.write", false);
  }

  public void requireHeadquartersAccess() {
    require(HEADQUARTERS_ACCESS, true);
  }

  private void require(String permission, boolean headquarters) {
    var caller =
        AuthorizationRules.currentPrincipal()
            .orElseThrow(() -> IamError.error("unauthenticated", 401));
    IamError.require(
        caller.type() == PrincipalType.USER
            && caller.isAdminContext()
            && TenantContext.require().equals(caller.tenantId())
            && (!headquarters || installation.permits(caller.tenantId()))
            && caller.sessionId() != null,
        "forbidden",
        403);
    store.tx(
        () -> {
          var session = sessions.activeById(caller.sessionId());
          IamError.require(
              session != null
                  && caller.subject().equals(session.path("accountId").asString())
                  && "admin".equals(session.path("audience").asString())
                  && !session.has("managedInstance"),
              "unauthenticated",
              401);
          IamError.require(
              permissions
                  .resolve(caller.tenantId(), caller.subject(), "admin")
                  .contains(permission),
              "forbidden",
              403);
          return null;
        });
  }
}
