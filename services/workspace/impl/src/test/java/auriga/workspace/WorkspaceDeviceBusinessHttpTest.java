package auriga.workspace;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import auriga.common.context.*;
import auriga.common.error.*;
import auriga.common.security.*;
import auriga.contracts.org.v1.Member;
import auriga.contracts.org.v1.MemberStatus;
import auriga.iam.api.*;
import auriga.workspace.api.WorkspaceInputs;
import auriga.workspace.web.WorkspacePluginController;
import auriga.workspace.web.model.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class WorkspaceDeviceBusinessHttpTest {
  @Test
  void manifestIsAvailableOnlyWhileTheDeviceIsCurrent() throws Exception {
    var tenant = UUID.randomUUID();
    var account = UUID.randomUUID();
    var device = UUID.randomUUID();
    var actor =
        new AurigaPrincipal(
            account.toString(),
            tenant,
            PrincipalType.DEVICE,
            TokenContext.DEVICE,
            null,
            device.toString(),
            "member",
            List.of(),
            Set.of(),
            null,
            null,
            null);
    var inputs = mock(WorkspaceInputs.class);
    when(inputs.member(tenant, account))
        .thenReturn(
            Member.newBuilder()
                .setStatus(MemberStatus.MEMBER_STATUS_ACTIVE)
                .setDisplayName("Example")
                .build());
    var manifest = new ConnectManifest();
    manifest.setPanel(new ConnectManifestPanel());
    var state = new AtomicInteger();
    DeviceBusinessAccess access =
        (t, a, d) -> {
          assertEquals(tenant, t);
          assertEquals(account.toString(), a);
          assertEquals(device.toString(), d);
          if (state.get() == 503) throw new AurigaException(CommonErrors.UNAVAILABLE);
          if (state.get() == 403) throw new AurigaException(CommonErrors.FORBIDDEN);
        };
    var mvc =
        MockMvcBuilders.standaloneSetup(new WorkspacePluginController(null, inputs, null, manifest))
            .addInterceptors(
                new DeviceBusinessRequests(access, new String[] {"/api/workspace/v1/**"}))
            .setControllerAdvice(
                new ProblemExceptionHandler(
                    new Problems(new ErrorMessages(List.of(), Locale.ENGLISH))))
            .build();
    for (int expected : List.of(200, 503, 200, 403)) {
      state.set(expected);
      var response =
          RequestContext.start(null, null)
              .withPrincipal(actor)
              .call(
                  () ->
                      TenantContext.call(
                          tenant,
                          () ->
                              mvc.perform(
                                      get("/api/workspace/v1/connect/manifest")
                                          .header("Auriga-Protocol", "1"))
                                  .andReturn()
                                  .getResponse()));
      assertEquals(expected, response.getStatus());
      if (expected == 200) assertTrue(response.getContentAsString().contains(account.toString()));
    }
    verify(inputs, times(2)).member(tenant, account);
  }
}
