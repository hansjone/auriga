package auriga.platform;

import auriga.common.context.TenantContext;
import auriga.ops.runtime.OpsRuntimeService;
import auriga.org.OrgService;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Inventory explicitly requires current ownership, even when a delegated role grants the
 * permission.
 */
@Configuration(proxyBeanMethods = false)
@ConditionalOnExpression("${auriga.platform.combined:false} && ${auriga.ops.runtime.enabled:false}")
class PlatformInventoryConfiguration {
  @Bean
  OpsRuntimeService.InventoryAccess opsInventoryAccess(OrgService org) {
    return (tenant, account) ->
        TenantContext.call(
            tenant,
            () -> {
              var current = org.getEffectivePermissions(account);
              return "active".equals(current.status())
                  && "member".equals(current.memberType())
                  && current.roleKeys().contains("owner")
                  && current.permissions().contains("ops.inventory.read");
            });
  }
}
