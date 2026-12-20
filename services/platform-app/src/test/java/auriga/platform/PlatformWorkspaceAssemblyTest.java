package auriga.platform;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import auriga.common.context.TenantContext;
import auriga.contracts.org.v1.*;
import auriga.iam.CloudDshAuthorization;
import auriga.iam.IamGrpcCloudDsh;
import auriga.iam.IamGrpcSessions;
import auriga.org.OrgService;
import auriga.testsupport.PostgresExtension;
import auriga.workspace.WorkspaceModuleConfiguration;
import auriga.workspace.api.WorkspaceInputs;
import auriga.workspace.persistence.WorkspaceStore;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import tools.jackson.databind.json.JsonMapper;

@ExtendWith(PostgresExtension.class)
class PlatformWorkspaceAssemblyTest {
  @Test
  void cloudAccessStartsWithOnlyWorkspaceRolesAndTheInternalListener() {
    var roles =
        PostgresExtension.serviceRoles(
            PlatformWorkspaceAssemblyTest.class,
            "cloud_workspace_owner",
            "cloud_workspace_app",
            "workspace");
    var tenant = UUID.randomUUID();
    var account = UUID.randomUUID();
    var org = mock(OrgService.class);
    when(org.memberJson(account))
        .thenAnswer(
            call -> {
              assertEquals(tenant, TenantContext.require());
              return JsonMapper.builder()
                  .build()
                  .createObjectNode()
                  .put("displayName", "member")
                  .put("status", "active")
                  .put("memberType", "member");
            });
    new ApplicationContextRunner()
        .withUserConfiguration(
            PlatformWorkspaceConfiguration.class,
            WorkspaceModuleConfiguration.class,
            PlatformCloudDshConfiguration.class)
        .withBean(OrgService.class, () -> org)
        .withBean(CloudDshAuthorization.class, () -> mock(CloudDshAuthorization.class))
        .withBean(IamGrpcSessions.class, () -> mock(IamGrpcSessions.class))
        .withPropertyValues(
            "auriga.platform.combined=true",
            "auriga.services.workspace.enabled=true",
            "auriga.services.iam.enabled=true",
            "auriga.grpc.server.enabled=true",
            "auriga.grpc.server.tls-trust-cert-collection=ca.crt",
            "auriga.grpc.server.tls-cert-chain=server.crt",
            "auriga.grpc.server.tls-private-key=server.key",
            "auriga.platform.workspace.jdbc-url="
                + PostgresExtension.database(PlatformWorkspaceAssemblyTest.class)
                    .jdbcUrl()
                    .split("\\?")[0],
            "auriga.platform.workspace.username=" + roles.runtime().role(),
            "auriga.platform.workspace.password=",
            "auriga.platform.workspace.migration-username=" + roles.owner().role(),
            "auriga.platform.workspace.migration-password=")
        .run(
            ctx -> {
              assertNull(ctx.getStartupFailure());
              assertNotNull(ctx.getBean(IamGrpcCloudDsh.class));
              var store = ctx.getBean(WorkspaceStore.class);
              TenantContext.run(
                  tenant,
                  () ->
                      store.tx(
                          () -> {
                            assertEquals(
                                roles.runtime().role(),
                                store.jdbc.queryForObject("SELECT current_user", String.class));
                            assertEquals(
                                0,
                                store.jdbc.queryForObject(
                                    "SELECT count(*) FROM cloud_dsh_grant", Integer.class));
                            return null;
                          }));
              var member = ctx.getBean(WorkspaceInputs.class).member(tenant, account);
              assertEquals(account.toString(), member.getAccountId());
              assertEquals(tenant.toString(), member.getTenantId());
              assertEquals(MemberStatus.MEMBER_STATUS_ACTIVE, member.getStatus());
              assertTrue(TenantContext.current().isEmpty());
              for (var name :
                  List.of(
                      "workspaceTemplates",
                      "workspaceNodeCa",
                      "workspaceService",
                      "workspaceTicker",
                      "workspaceManagedBindings",
                      "managedInstanceBindingGrpc",
                      "workspaceApiChain",
                      "workspaceController",
                      "workspacePluginController")) {
                assertFalse(ctx.containsBean(name), name);
              }
            });
  }
}
