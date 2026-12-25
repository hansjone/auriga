package auriga.platform;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import auriga.common.events.EventPublisher;
import auriga.common.grpc.GrpcAuthorizationCheck;
import auriga.iam.*;
import auriga.workspace.api.WorkspaceInputs;
import auriga.workspace.persistence.WorkspaceStore;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

class PlatformCloudDshConfigurationTest {
  private final ApplicationContextRunner context =
      new ApplicationContextRunner()
          .withUserConfiguration(PlatformCloudDshConfiguration.class)
          .withPropertyValues(
              "auriga.platform.combined=true",
              "auriga.services.workspace.enabled=true",
              "auriga.services.iam.enabled=true",
              "auriga.grpc.server.enabled=true",
              "auriga.grpc.server.tls-cert-chain=server.crt",
              "auriga.grpc.server.tls-private-key=server.key")
          .withBean(IamGrpcSessions.class, () -> mock(IamGrpcSessions.class))
          .withBean(CloudDshAuthorization.class, () -> mock(CloudDshAuthorization.class))
          .withBean(WorkspaceInputs.class, () -> mock(WorkspaceInputs.class))
          .withBean(WorkspaceStore.class, () -> mock(WorkspaceStore.class))
          .withBean(
              "workspaceEventPublisher", EventPublisher.class, () -> mock(EventPublisher.class));

  @Test
  void registersOnTheInternalMtlsListener() {
    context
        .withPropertyValues("auriga.grpc.server.tls-trust-cert-collection=ca.crt")
        .run(
            ctx -> {
              assertNull(ctx.getStartupFailure());
              var grpc = ctx.getBean(IamGrpcCloudDsh.class);
              GrpcAuthorizationCheck.verify(List.of(grpc), Set.of());
              assertEquals(
                  List.of(
                      "CheckAccess",
                      "IssueCloudModelToken",
                      "IssueCloudNetworkSubmitToken",
                      "ListAccess",
                      "PrepareCloudNetworkTicket",
                      "ReadCloudNetworkConfig",
                      "RegisterCloudNetworkNode",
                      "RenameAgent",
                      "SetAccess",
                      "SetSharing",
                      "TaskIdentity"),
                  grpc.bindService().getMethods().stream()
                      .map(method -> method.getMethodDescriptor().getBareMethodName())
                      .sorted()
                      .toList());
            });
  }

  @Test
  void recognizesThePlatformEnvironmentVariableForClientTrust() {
    context
        .withInitializer(
            ctx ->
                ctx.getEnvironment()
                    .getPropertySources()
                    .addFirst(
                        new org.springframework.core.env.SystemEnvironmentPropertySource(
                            "test-environment",
                            Map.of("AURIGA_GRPC_SERVER_TLS_TRUST_CERT_COLLECTION", "ca.crt"))))
        .run(ctx -> assertNotNull(ctx.getBean(IamGrpcCloudDsh.class)));
  }

  @Test
  void requiresMutualTlsAndBothLocalAuthorities() {
    context.run(ctx -> assertTrue(ctx.getBeansOfType(IamGrpcCloudDsh.class).isEmpty()));
    for (var disabled :
        List.of(
            "auriga.platform.combined=false",
            "auriga.services.workspace.enabled=false",
            "auriga.services.iam.enabled=false",
            "auriga.grpc.server.enabled=false"))
      context
          .withPropertyValues("auriga.grpc.server.tls-trust-cert-collection=ca.crt", disabled)
          .run(ctx -> assertTrue(ctx.getBeansOfType(IamGrpcCloudDsh.class).isEmpty()));
  }
}
