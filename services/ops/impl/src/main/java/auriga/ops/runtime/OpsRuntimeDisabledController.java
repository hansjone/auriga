package auriga.ops.runtime;

import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.security.AdminOnly;
import auriga.common.security.RequiresPermission;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** A disabled installation has no worker or store. Do not expose any operational data. */
@RestController
@ConditionalOnExpression(OpsRuntimeDisabledController.DISABLED)
@AdminOnly
public class OpsRuntimeDisabledController {
  static final String DISABLED =
      "${auriga.platform.combined:false} && ${auriga.services.ops.enabled:true} && !${auriga.ops.runtime.enabled:false}";
  static final String INVENTORY = "/api/workspace/v1/admin/ops/inventory";
  static final String BACKUPS = "/api/workspace/v1/admin/ops/backups";

  @GetMapping(INVENTORY)
  @RequiresPermission("ops.inventory.read")
  public void inventory() {
    throw disabled();
  }

  @GetMapping(BACKUPS)
  @RequiresPermission("ops.backups.read")
  public void backups() {
    throw disabled();
  }

  private static AurigaException disabled() {
    return AurigaException.of(CommonErrors.UNAVAILABLE, "reason", "ops.runtime_disabled");
  }
}
