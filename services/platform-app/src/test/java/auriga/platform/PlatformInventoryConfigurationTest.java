package auriga.platform;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import auriga.common.context.TenantContext;
import auriga.org.OrgService;
import java.util.*;
import org.junit.jupiter.api.Test;

class PlatformInventoryConfigurationTest {
  @Test
  void checksCurrentOwnerAndPermissionInTheInstallationTenant() {
    var tenant = UUID.randomUUID();
    var account = UUID.randomUUID();
    var org = mock(OrgService.class);
    var access = new PlatformInventoryConfiguration().opsInventoryAccess(org);
    var granted = List.of("ops.inventory.read");
    var owners = List.of("owner");
    var member = new OrgService.Effective("member", "active", owners, granted);
    for (var row :
        List.of(
            member,
            new OrgService.Effective("member", "active", List.of("delegated"), granted),
            new OrgService.Effective("member", "disabled", owners, granted),
            new OrgService.Effective("external", "active", owners, granted),
            new OrgService.Effective("member", "active", owners, List.of()))) {
      doAnswer(
              invocation -> {
                assertEquals(tenant, TenantContext.current().orElseThrow());
                return row;
              })
          .when(org)
          .getEffectivePermissions(account);
      assertEquals(row == member, access.canRead(tenant, account));
      assertTrue(TenantContext.current().isEmpty());
    }
  }
}
