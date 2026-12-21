package auriga.platform;

import auriga.common.audit.OutboxAuditLogger;
import auriga.common.events.EventPublisher;
import auriga.iam.CloudDshAuthorization;
import auriga.iam.IamGrpcCloudDsh;
import auriga.iam.IamGrpcSessions;
import auriga.iam.IamNetworkAuthority;
import auriga.iam.IamNetworkClient;
import auriga.iam.TokenService;
import auriga.workspace.api.WorkspaceInputs;
import auriga.workspace.app.CloudDshService;
import auriga.workspace.persistence.WorkspaceStore;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.autoconfigure.condition.*;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;

/** Bind on the combined platform's existing internal mTLS listener only. */
@Configuration(proxyBeanMethods = false)
@ConditionalOnExpression(
    "${auriga.platform.combined:false} && ${auriga.services.iam.enabled:true} && ${auriga.services.workspace.enabled:false} && ${auriga.grpc.server.enabled:false}")
@ConditionalOnProperty(
    prefix = "auriga.grpc.server",
    name = {"tls-cert-chain", "tls-private-key", "tls-trust-cert-collection"})
public class PlatformCloudDshConfiguration {
  @Bean
  IamGrpcCloudDsh cloudDshGrpc(
      CloudDshAuthorization auth,
      IamGrpcSessions transportGuard,
      WorkspaceStore store,
      WorkspaceInputs org,
      @Qualifier("workspaceEventPublisher") EventPublisher events,
      ObjectProvider<IamNetworkAuthority> networkAuthority,
      ObjectProvider<IamNetworkClient> networkClient,
      ObjectProvider<TokenService> tokenService,
      Environment environment) {
    return new IamGrpcCloudDsh(
        auth,
        new CloudDshService(store, org, new OutboxAuditLogger(events)),
        networkAuthority.getIfAvailable(),
        networkClient.getIfAvailable(),
        tokenService.getIfAvailable(),
        environment);
  }
}
