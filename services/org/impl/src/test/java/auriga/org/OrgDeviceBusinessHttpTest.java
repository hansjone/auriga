package auriga.org;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import auriga.common.context.*;
import auriga.common.error.*;
import auriga.common.security.*;
import auriga.contracts.iam.v1.*;
import auriga.iam.api.DeviceBusinessAccess;
import io.grpc.*;
import io.grpc.stub.StreamObserver;
import java.net.InetSocketAddress;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class OrgDeviceBusinessHttpTest {
  final UUID tenant = UUID.randomUUID();
  final String owner = UUID.randomUUID().toString(), device = UUID.randomUUID().toString();
  final AtomicInteger state = new AtomicInteger(200);
  final AtomicInteger calls = new AtomicInteger();

  void check(String tenantId, String account, String deviceId) {
    assertEquals(tenant.toString(), tenantId);
    assertEquals(owner, account);
    assertEquals(device, deviceId);
    calls.incrementAndGet();
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void normalOrgReadsFollowCurrentDeviceAuthority(boolean split) throws Exception {
    var beans = new StaticListableBeanFactory();
    ManagedChannel channel = null;
    Server server = null;
    try {
      if (split) {
        var iam =
            new DeviceAccessServiceGrpc.DeviceAccessServiceImplBase() {
              @Override
              public void verifyOrgDevice(
                  VerifyOrgDeviceRequest req, StreamObserver<VerifyOrgDeviceResponse> reply) {
                check(req.getTenantId(), req.getAccountId(), req.getDeviceId());
                if (state.get() == 503) {
                  reply.onError(Status.UNAVAILABLE.asRuntimeException());
                  return;
                }
                reply.onNext(
                    VerifyOrgDeviceResponse.newBuilder().setActive(state.get() == 200).build());
                reply.onCompleted();
              }
            };
        server =
            io.grpc.netty.shaded.io.grpc.netty.NettyServerBuilder.forAddress(
                    new InetSocketAddress("127.0.0.1", 0))
                .addService(iam)
                .build()
                .start();
        channel =
            ManagedChannelBuilder.forAddress("127.0.0.1", server.getPort()).usePlaintext().build();
        beans.addBean("orgIamChannel", channel);
      } else {
        DeviceBusinessAccess local =
            (t, a, d) -> {
              check(t.toString(), a, d);
              if (state.get() == 503) throw new AurigaException(CommonErrors.UNAVAILABLE);
              if (state.get() == 403) throw new AurigaException(CommonErrors.FORBIDDEN);
            };
        beans.addBean("iamBusinessDeviceAccess", local);
      }
      var org = mock(OrgService.class);
      var payload =
          tools.jackson.databind.node.JsonNodeFactory.instance.objectNode().put("read", true);
      when(org.me()).thenReturn(payload);
      when(org.myQuota()).thenReturn(payload);
      when(org.tenantJson(null)).thenReturn(payload);
      when(org.previewInvitation("example")).thenReturn(payload);
      var security =
          new OrgRuntimeConfiguration()
              .orgBusinessDeviceRequests(
                  beans.getBeanProvider(DeviceBusinessAccess.class),
                  beans.getBeanProvider(ManagedChannel.class));
      var mvc =
          MockMvcBuilders.standaloneSetup(new OrgPortalController(org))
              .addInterceptors(security)
              .setControllerAdvice(
                  new ProblemExceptionHandler(
                      new Problems(new ErrorMessages(List.of(), Locale.ENGLISH))))
              .build();
      var actor = actor(PrincipalType.DEVICE, TokenContext.DEVICE, device);
      for (int expected : List.of(200, 503, 200, 403)) {
        state.set(expected);
        for (String path : List.of("me", "me/quota", "tenant")) {
          var response = send(mvc, actor, path);
          assertEquals(expected, response.getStatus(), path);
          if (expected == 200) assertTrue(response.getContentAsString().contains("\"read\":true"));
        }
      }
      assertEquals(200, send(mvc, actor, "invitations/preview/example").getStatus());
      assertEquals(
          200, send(mvc, actor(PrincipalType.USER, TokenContext.PORTAL, null), "me").getStatus());
      assertEquals(12, calls.get());
      verify(org, times(3)).me();
      verify(org, times(2)).myQuota();
      verify(org, times(2)).getTenant();
    } finally {
      if (channel != null) channel.shutdownNow();
      if (server != null) server.shutdownNow();
    }
  }

  private AurigaPrincipal actor(PrincipalType type, TokenContext context, String did) {
    return new AurigaPrincipal(
        owner, tenant, type, context, null, did, "member", List.of(), Set.of(), null, null, null);
  }

  private org.springframework.mock.web.MockHttpServletResponse send(
      MockMvc mvc, AurigaPrincipal actor, String path) throws Exception {
    return RequestContext.start(null, null)
        .withPrincipal(actor)
        .call(
            () ->
                TenantContext.call(
                    tenant,
                    () -> mvc.perform(get("/api/org/v1/" + path)).andReturn().getResponse()));
  }
}
