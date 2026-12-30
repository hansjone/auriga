package auriga.org;

import auriga.common.events.EventPublisher;
import auriga.common.grpc.AurigaClientInterceptor;
import auriga.common.grpc.GrpcChannels;
import auriga.common.persistence.TenantTransactionManager;
import auriga.common.security.AurigaWebSecurity;
import auriga.common.security.EndpointAuthorizationCheck;
import auriga.common.security.ProblemSecurityHandlers;
import auriga.contracts.deploymentconfig.DeploymentAccess;
import auriga.contracts.iam.v1.VerifyOrgDeviceRequest;
import auriga.iam.api.*;
import io.grpc.BindableService;
import io.grpc.ManagedChannel;
import java.nio.file.Path;
import java.time.Clock;
import javax.sql.DataSource;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Lazy;
import org.springframework.context.annotation.Primary;
import org.springframework.core.annotation.Order;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

@Configuration(proxyBeanMethods = false)
@ConditionalOnExpression(
    "${auriga.services.org.enabled:true} && ('${auriga.service.schema:}' == 'org' || ${auriga.platform.combined:false})")
public class OrgRuntimeConfiguration {
  @Bean
  DeviceBusinessRequests orgBusinessDeviceRequests(
      @Qualifier("iamBusinessDeviceAccess") ObjectProvider<DeviceBusinessAccess> local,
      @Qualifier("orgIamChannel") ObjectProvider<ManagedChannel> channels) {
    var authority =
        BusinessDeviceClient.route(
            local::getIfAvailable,
            channels::getIfAvailable,
            (iam, tenant, account, device) ->
                iam.verifyOrgDevice(
                        VerifyOrgDeviceRequest.newBuilder()
                            .setTenantId(tenant.toString())
                            .setAccountId(account)
                            .setDeviceId(device)
                            .build())
                    .getActive());
    return new DeviceBusinessRequests(authority, new String[] {"/api/org/v1/**"});
  }

  @Bean(destroyMethod = "shutdownNow")
  @Lazy
  @ConditionalOnExpression("!${auriga.platform.combined:false}")
  @ConditionalOnProperty(name = "auriga.remote.iam.target")
  ManagedChannel orgIamChannel(Environment env, AurigaClientInterceptor interceptor) {
    return GrpcChannels.openTls(
        GrpcChannels.target(env, "iam"),
        Path.of(env.getRequiredProperty("auriga.org.iam-client-certificate-file")).toFile(),
        Path.of(env.getRequiredProperty("auriga.org.iam-client-key-file")).toFile(),
        Path.of(env.getRequiredProperty("auriga.org.iam-ca-file")).toFile(),
        interceptor);
  }

  @Bean
  org.springframework.boot.ApplicationRunner orgBuiltinPermissions(OrgService service) {
    return args -> service.initializeBuiltinPermissions();
  }

  @Bean
  @org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean(OrgStore.class)
  OrgStore orgStore(
      org.springframework.beans.factory.ListableBeanFactory beans,
      @org.springframework.beans.factory.annotation.Qualifier("orgTransactionManager")
          ObjectProvider<TenantTransactionManager> orgTx,
      ObjectProvider<TenantTransactionManager> tx) {
    DataSource source;
    TenantTransactionManager manager;
    if (beans.containsBean("orgDataSource")) {
      source = beans.getBean("orgDataSource", DataSource.class);
      manager =
          orgTx.getIfAvailable(
              () -> {
                throw new IllegalStateException(
                    "orgDataSource present but orgTransactionManager missing");
              });
    } else {
      source = beans.getBean(DataSource.class);
      manager = orgTx.getIfAvailable(tx::getObject);
    }
    return new OrgStore(new JdbcTemplate(source), manager);
  }

  @Bean
  @org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean(Clock.class)
  Clock orgClock() {
    return Clock.systemUTC();
  }

  @Bean
  auriga.org.api.MemberNames memberNames(OrgStore store) {
    return new OrgMemberNames(store);
  }

  @Bean
  OrgService orgService(
      OrgStore store,
      org.springframework.beans.factory.ListableBeanFactory beans,
      @org.springframework.beans.factory.annotation.Qualifier("orgEventPublisher")
          ObjectProvider<EventPublisher> orgEvents,
      ObjectProvider<EventPublisher> events,
      Clock clock,
      ObjectProvider<DeploymentAccess> deploymentAccess,
      org.springframework.core.env.Environment environment) {
    EventPublisher publisher;
    if (beans.containsBean("orgEventPublisher")) {
      publisher =
          orgEvents.getIfAvailable(
              () -> {
                throw new IllegalStateException("orgEventPublisher bean missing");
              });
    } else {
      publisher = orgEvents.getIfAvailable(events::getObject);
    }
    // Even a primary bean cannot disambiguate multiple installation identities safely.
    var sources = deploymentAccess.stream().limit(2).toList();
    String edgeFile = environment.getProperty("AURIGA_SECURITY_EDGE_CONFIG_FILE");
    var service =
        new OrgService(
            store,
            publisher,
            clock,
            sources.size() == 1 ? sources.getFirst() : null,
            edgeFile == null || edgeFile.isBlank() ? null : java.nio.file.Path.of(edgeFile));
    if (sources.size() == 1) service.entryMonitor.start(sources.getFirst());
    return service;
  }

  @Bean
  EntryMonitor orgEntryMonitor(OrgService service) {
    return service.entryMonitor;
  }

  @Bean
  @Primary
  OrgPermissionResolver orgPermissionResolver(OrgService org) {
    return new OrgPermissionResolver(org);
  }

  @Bean
  @Primary
  IdentityPolicyHooks orgIdentityPolicyHooks(OrgService org, UacOrgPolicy uac) {
    return new OrgIdentityPolicyHooks(org, uac);
  }

  @Bean
  UacOrgPolicy orgUacPolicy(OrgStore store, OrgService org, Clock clock) {
    return new UacOrgPolicy(store, org, clock);
  }

  @Bean
  org.springframework.boot.ApplicationRunner orgUacVerificationRecords(
      UacOrgPolicy uac, org.springframework.core.env.Environment env) {
    String path = env.getProperty("auriga.org.uac-verifications-file");
    return args ->
        uac.provision(path == null || path.isBlank() ? null : java.nio.file.Path.of(path));
  }

  @Bean
  BindableService orgTenantGrpc(OrgService org) {
    return new OrgGrpcServices.TenantGrpc(org);
  }

  @Bean
  BindableService orgMemberGrpc(OrgService org) {
    return new OrgGrpcServices.MemberGrpc(org);
  }

  @Bean
  BindableService orgAuthorizationGrpc(OrgService org) {
    return new OrgGrpcServices.AuthorizationGrpc(org);
  }

  @Bean
  BindableService orgInvitationGrpc(OrgService org) {
    return new OrgGrpcServices.InvitationGrpc(org);
  }

  @Bean
  BindableService orgQuotaGrpc(OrgService org) {
    return new OrgGrpcServices.QuotaGrpc(org);
  }

  @Bean
  BindableService orgPolicyGrpc(OrgService org) {
    return new OrgGrpcServices.PolicyGrpc(org);
  }

  @Bean
  @Order(2)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  SecurityFilterChain orgApiChain(
      HttpSecurity http,
      JwtDecoder decoder,
      ProblemSecurityHandlers handlers,
      auriga.common.autoconfigure.AurigaProperties properties,
      ObjectProvider<RequestMappingHandlerMapping> mappings)
      throws Exception {
    http.securityMatcher("/api/org/**");
    return AurigaWebSecurity.build(
        http,
        decoder,
        handlers,
        properties.getSecurity().getPublicPaths(),
        EndpointAuthorizationCheck.publicEndpoints(mappings));
  }
}
