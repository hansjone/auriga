package auriga.iam.api;

import auriga.common.error.*;
import auriga.common.security.*;
import java.util.UUID;

/** Online validation of the device backing a previously authenticated business request. */
@FunctionalInterface
public interface DeviceBusinessAccess {
  void require(UUID tenant, String account, String device);

  default void check(AurigaPrincipal actor) {
    if (actor == null || actor.type() != PrincipalType.DEVICE) return;
    if (actor.context() != TokenContext.DEVICE || actor.deviceId() == null)
      throw new AurigaException(CommonErrors.FORBIDDEN);
    require(actor.tenantId(), actor.subject(), actor.deviceId());
  }
}
