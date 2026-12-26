package auriga.ops.runtime;

import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.error.Problems;
import auriga.common.security.AdminOnly;
import auriga.common.security.RequiresPermission;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.http.ResponseEntity;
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
  private final Problems problems;

  public OpsRuntimeDisabledController(Problems problems) {
    this.problems = problems;
  }

  @GetMapping(INVENTORY)
  @RequiresPermission("ops.inventory.read")
  public ResponseEntity<Object> inventory(HttpServletRequest request) {
    return disabled(request);
  }

  @GetMapping(BACKUPS)
  @RequiresPermission("ops.backups.read")
  public ResponseEntity<Object> backups(HttpServletRequest request) {
    return disabled(request);
  }

  private ResponseEntity<Object> disabled(HttpServletRequest request) {
    // An intentionally disabled service is expected. Avoid logging a 5xx stack trace on each read.
    return problems.response(
        AurigaException.of(CommonErrors.UNAVAILABLE, "reason", "ops.runtime_disabled"),
        CommonErrors.UNAVAILABLE.httpStatus(),
        request);
  }
}
