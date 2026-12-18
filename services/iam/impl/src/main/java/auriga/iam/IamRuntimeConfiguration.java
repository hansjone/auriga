package auriga.iam;

import auriga.common.audit.AuditLogger;
import auriga.common.events.EventPublisher;
import auriga.common.persistence.TenantTransactionManager;
import auriga.iam.api.*;
import java.net.URI;
import java.nio.file.Path;
import java.time.*;
import java.util.*;
import java.util.UUID;
import org.springframework.boot.autoconfigure.condition.*;
import org.springframework.boot.context.properties.bind.*;
import org.springframework.context.annotation.*;
import org.springframework.core.annotation.Order;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.web.SecurityFilterChain;
import tools.jackson.databind.node.ObjectNode;

/** Explicit issuer + encryption key required; an unconfigured skeleton exposes no IAM endpoints. */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(prefix = "auriga.iam", name = "issuer")
@org.springframework.boot.autoconfigure.condition.ConditionalOnExpression(
    "${auriga.services.iam.enabled:true}")
public class IamRuntimeConfiguration {
  @Bean
  DeviceBusinessAccess iamBusinessDeviceAccess(
      IamStore store, SessionManager sessions, TokenService tokens, StandardDevices standard) {
    var devices = new DeviceAccessAuthority(store, sessions, tokens).standardDevices(standard);
    return (tenant, account, device) -> {
      if (devices.businessCredential(tenant.toString(), account, device) == null)
        throw new auriga.common.error.AurigaException(auriga.common.error.CommonErrors.FORBIDDEN);
    };
  }

  @Bean
  DeviceBusinessRequests iamBusinessDeviceRequests(
      @org.springframework.beans.factory.annotation.Qualifier("iamBusinessDeviceAccess")
          DeviceBusinessAccess access) {
    return new DeviceBusinessRequests(
        access,
        new String[] {"/api/iam/v1/me", "/api/iam/v1/me/**"},
        "/api/iam/v1/me/device-session",
        "/api/iam/v1/me/device-profile",
        "/api/iam/v1/me/desktop-report",
        "/api/iam/v1/me/uac/credentials");
  }

  @Bean
  PlacementAuthorization iamPlacementAuthorization(
      IamStore store,
      SessionManager sessions,
      PermissionResolver permissions,
      auriga.iam.api.CredentialInstallationScope installation) {
    return new IamPlacementAuthorization(store, sessions, permissions, installation);
  }

  @Bean
  CloudDshAuthorization iamCloudDshAuthorization(
      IamStore store,
      SessionManager sessions,
      UacSessions uac,
      PermissionResolver permissions,
      CredentialInstallationScope installation,
      Clock clock) {
    return new CloudDshAuthorization(store, sessions, uac, permissions, installation, clock);
  }

  @Bean
  IamPlatformSystemAgents iamPlatformSystemAgents(
      IamStore store,
      SessionManager sessions,
      PermissionResolver permissions,
      PlacementAuthorization admin,
      auriga.iam.api.CredentialInstallationScope installation,
      Clock clock,
      TokenService tokens,
      Environment environment) {
    return new IamPlatformSystemAgents(store, sessions, permissions, admin, installation, clock)
        .withNetwork(tokens, new IamDeviceNetworkInstallation(environment));
  }

  @Bean
  auriga.common.security.AccessTokenSettings iamLocalTokenSettings(
      auriga.contracts.deploymentconfig.DeploymentAccess access,
      auriga.common.autoconfigure.AurigaProperties properties,
      Clock clock,
      Environment env) {
    var jwt = properties.getSecurity().getJwt();
    if (jwt.getIssuer() != null && !access.issuer().equals(jwt.getIssuer()))
      throw new IllegalStateException("IAM token verification issuer must equal deployment issuer");
    // The URI is metadata only: both decoders below receive a local, public-key-only source.
    return new auriga.common.security.AccessTokenSettings(
            access.issuer(),
            URI.create(access.issuer() + "/oauth2/jwks"),
            jwt.getAudience(),
            jwt.getClockSkew(),
            jwt.getJwksCacheTtl(),
            jwt.getJwksMinRefreshInterval(),
            clock,
            access.issuer().startsWith("http://"))
        .withIssuerOrigins(issuerOrigins(env));
  }

  @Bean
  com.nimbusds.jose.jwk.source.JWKSource<com.nimbusds.jose.proc.SecurityContext> iamLocalJwkSource(
      SigningKeys keys, auriga.common.security.AccessTokenSettings settings) {
    return com.nimbusds.jose.jwk.source.JWKSourceBuilder
        .<com.nimbusds.jose.proc.SecurityContext>create(
            new com.nimbusds.jose.jwk.source.JWKSetSource<>() {
              @Override
              public com.nimbusds.jose.jwk.JWKSet getJWKSet(
                  com.nimbusds.jose.jwk.source.JWKSetCacheRefreshEvaluator refresh,
                  long now,
                  com.nimbusds.jose.proc.SecurityContext context)
                  throws com.nimbusds.jose.KeySourceException {
                try {
                  return com.nimbusds.jose.jwk.JWKSet.parse(keys.jwks().toString())
                      .toPublicJWKSet();
                } catch (java.text.ParseException | RuntimeException e) {
                  throw new com.nimbusds.jose.KeySourceException(
                      "Local IAM public keys unavailable", e);
                }
              }

              @Override
              public void close() {}
            })
        .cache(
            settings.jwksCacheTtl().toMillis(),
            com.nimbusds.jose.jwk.source.JWKSourceBuilder.DEFAULT_CACHE_REFRESH_TIMEOUT)
        .refreshAheadCache(false)
        .rateLimited(Math.max(1, settings.jwksMinRefreshInterval().toMillis()))
        .retrying(true)
        .build();
  }

  @Bean
  org.springframework.security.oauth2.jwt.JwtDecoder iamAccessTokenDecoder(
      auriga.common.security.AccessTokenSettings settings,
      com.nimbusds.jose.jwk.source.JWKSource<com.nimbusds.jose.proc.SecurityContext> source) {
    return auriga.common.security.AccessTokenDecoders.create(settings, source);
  }

  @Bean
  auriga.common.security.InternalTokenVerifier iamInternalTokenVerifier(
      auriga.common.security.AccessTokenSettings settings,
      com.nimbusds.jose.jwk.source.JWKSource<com.nimbusds.jose.proc.SecurityContext> source) {
    return new auriga.common.security.InternalTokenVerifier(
        new auriga.common.security.AccessTokenVerifier(
            auriga.common.security.AccessTokenDecoders.createInternal(settings, source)));
  }

  @Bean
  ContractSchemas iamSchemas() {
    return new ContractSchemas();
  }

  @Bean
  UacRevalidationConfiguration iamUacRevalidationConfiguration(Environment env) {
    return new UacRevalidationConfiguration(env);
  }

  @Bean
  @ConditionalOnMissingBean(auriga.iam.api.UacEnterpriseAdapter.class)
  auriga.iam.api.UacEnterpriseAdapter iamUacAdapter(Environment env) {
    tools.jackson.databind.JsonNode settings = Json.object();
    String file = env.getProperty("auriga.iam.uac.adapter-config-file");
    if (file != null) {
      try (var input = java.nio.file.Files.newInputStream(Path.of(file))) {
        byte[] bytes = input.readNBytes(UacTokenVerification.MAX_BODY + 1);
        if (bytes.length > UacTokenVerification.MAX_BODY) throw new IllegalArgumentException();
        settings = Json.MAPPER.readTree(bytes);
        if (!settings.isObject()) throw new IllegalArgumentException();
      } catch (java.io.IOException | RuntimeException error) {
        throw new IllegalArgumentException("Invalid private UAC adapter configuration");
      }
    }
    return new UacConfiguredAdapter(settings, false);
  }

  @Bean
  UacProviderService iamUacProviders(
      IamStore store,
      ProviderManager providers,
      auriga.iam.api.UacEnterpriseAdapter adapter,
      SessionManager sessions,
      AuditLogger audit,
      Clock clock) {
    return new UacProviderService(store, providers, adapter, sessions, audit, clock);
  }

  @Bean
  UacCredentialCipher iamUacCredentialCipher(ContractSchemas schemas, Environment env) {
    Map<String, String> keys =
        Binder.get(env)
            .bind("auriga.iam.uac.encryption.keys", Bindable.mapOf(String.class, String.class))
            .orElse(Map.of());
    String active = env.getProperty("auriga.iam.uac.encryption.active-key-id", "initial");
    if (keys.isEmpty()) keys = Map.of(active, env.getRequiredProperty("auriga.iam.encryption-key"));
    ObjectNode ring =
        Json.object(
            "activeKeyId",
            active,
            "decryptKeyIds",
            keys.keySet().stream().sorted().toList(),
            "revision",
            env.getProperty("auriga.iam.uac.encryption.revision", Long.class, 0L));
    return new UacCredentialCipher(schemas, ring, keys);
  }

  @Bean
  UacDiagnosticSettings iamUacDiagnosticSettings(
      IamStore store, UacProviderService providers, AuditLogger audit, Clock clock) {
    return new UacDiagnosticSettings(store, providers, audit, clock);
  }

  @Bean
  UacLokiSource iamUacLokiSource(Environment env) {
    return new UacLokiSource(env.getProperty("auriga.iam.uac.diagnostics.loki-origin"));
  }

  @Bean
  UacDiagnosticBundles iamUacDiagnosticBundles(
      IamStore store,
      UacProviderService providers,
      UacSessions uac,
      UacDiagnosticSettings settings,
      UacLokiSource loki,
      Clock clock,
      Environment env,
      org.springframework.beans.factory.ObjectProvider<auriga.audit.api.UacAuditEvents> audit,
      org.springframework.beans.factory.ObjectProvider<auriga.ops.api.UacOpsAlerts> ops,
      @org.springframework.beans.factory.annotation.Qualifier("iamEventPublisher")
          org.springframework.beans.factory.ObjectProvider<EventPublisher> iamEvents,
      org.springframework.beans.factory.ObjectProvider<EventPublisher> events) {
    return new UacDiagnosticBundles(
        store,
        providers,
        uac,
        settings,
        audit.getIfAvailable(),
        ops.getIfAvailable(),
        loki,
        iamEvents.getIfAvailable(events::getObject),
        clock,
        env.getProperty("auriga.iam.uac.sso-cookie.enabled", Boolean.class, true),
        java.nio.file.Path.of(System.getProperty("java.io.tmpdir")).toAbsolutePath().normalize());
  }

  @Bean
  UacTelemetry iamUacTelemetry(
      IamStore store,
      UacDiagnosticSettings settings,
      AuditLogger audit,
      Clock clock,
      UacSessions uac,
      org.springframework.beans.factory.ObjectProvider<auriga.ops.api.OpsSignals> ops) {
    var telemetry = new UacTelemetry(store, settings, audit, clock);
    uac.installTelemetry(telemetry);
    telemetry.signals = new UacSignals(store, ops.getIfAvailable(), clock);
    org.springframework.boot.logging.LoggingSystem.get(
            Thread.currentThread().getContextClassLoader())
        .setLogLevel("auriga.iam.uac.detail", org.springframework.boot.logging.LogLevel.DEBUG);
    return telemetry;
  }

  @Bean
  UacSessions iamUacSessions(
      IamStore store,
      UacCredentialCipher cipher,
      auriga.iam.api.UacEnterpriseAdapter adapter,
      ProviderManager providers,
      SessionManager sessions,
      Clock clock,
      UacRevalidationConfiguration policy) {
    return new UacSessions(store, cipher, adapter, providers, sessions, clock, policy);
  }

  @Bean
  UacFlow iamUacFlow(
      IamStore store,
      UacProviderService providers,
      ProviderManager generic,
      auriga.iam.api.UacEnterpriseAdapter adapter,
      UacSessions uac,
      LoginManager login,
      SessionManager sessions,
      Clock clock) {
    return new UacFlow(store, providers, generic, adapter, uac, login, sessions, clock);
  }

  @Bean
  UacNavigation iamUacNavigation(
      IamStore store,
      UacFlow flow,
      UacSessions uac,
      UacProviderService providers,
      LoginManager login,
      Clock clock,
      Environment env) {
    return new UacNavigation(
        store,
        flow,
        uac,
        providers,
        login,
        clock,
        env.getProperty("auriga.iam.uac.sso-cookie.enabled", "true"));
  }

  @Bean
  org.springframework.boot.web.servlet.FilterRegistrationBean<UacCorrelation>
      iamUacCorrelationFilter() {
    var bean =
        new org.springframework.boot.web.servlet.FilterRegistrationBean<>(new UacCorrelation());
    bean.setOrder(org.springframework.core.Ordered.HIGHEST_PRECEDENCE + 10);
    return bean;
  }

  @Bean(destroyMethod = "destroy")
  @ConditionalOnProperty(
      prefix = "auriga.iam.uac.worker",
      name = "enabled",
      havingValue = "true",
      matchIfMissing = true)
  UacWorker iamUacWorker(
      UacSessions uac,
      AuditLogger audit,
      UacTelemetry telemetry,
      org.springframework.beans.factory.ObjectProvider<IdentityPolicyHooks> hooks) {
    UacWorker worker = new UacWorker(uac, audit);
    worker.hooks(hooks::getIfAvailable);
    return worker;
  }

  @Bean
  org.springframework.boot.ApplicationRunner iamUacKeyGuard(
      IamStore store, UacCredentialCipher cipher) {
    return args -> new UacKeyRotation(store, cipher).verifyKeys();
  }

  @Bean
  Secrets iamSecrets(Environment env) {
    return new Secrets(env.getRequiredProperty("auriga.iam.encryption-key"));
  }

  @Bean
  @ConditionalOnMissingBean(IamStore.class)
  IamStore iamStore(
      org.springframework.beans.factory.ListableBeanFactory beans,
      TenantTransactionManager manager) {
    javax.sql.DataSource source =
        beans.containsBean("iamDataSource")
            ? beans.getBean("iamDataSource", javax.sql.DataSource.class)
            : beans.getBean(javax.sql.DataSource.class);
    return new IamStore(new JdbcTemplate(source), manager);
  }

  @Bean
  SigningKeys iamSigningKeys(IamStore store, Secrets secrets, Clock clock, Environment env) {
    return new SigningKeys(
        store,
        secrets,
        clock,
        Duration.ofSeconds(
            env.getProperty("auriga.iam.jwks-propagation-seconds", Long.class, 300L)));
  }

  @Bean
  @ConditionalOnMissingBean(PermissionResolver.class)
  PermissionResolver iamPermissionResolver(Environment env) {
    Map<String, String> configured =
        Binder.get(env)
            .bind("auriga.iam.permissions", Bindable.mapOf(String.class, String.class))
            .orElse(Map.of());
    return (tenant, subject, context) -> {
      String value = configured.getOrDefault(tenant + "/" + subject, "");
      return value.isBlank() ? Set.of() : Set.copyOf(List.of(value.split(" *, *")));
    };
  }

  @Bean
  auriga.iam.api.CredentialInstallationScope credentialInstallationScope(
      auriga.contracts.deploymentconfig.DeploymentAccess access) {
    return auriga.iam.api.CredentialInstallationScope.from(access);
  }

  @Bean
  TokenService iamTokens(
      SigningKeys keys,
      ContractSchemas schemas,
      PermissionResolver permissions,
      Clock clock,
      auriga.contracts.deploymentconfig.DeploymentAccess access,
      Environment env) {
    if (!access.issuer().equals(env.getRequiredProperty("auriga.iam.issuer")))
      throw new IllegalStateException("IAM issuer must equal deployment portal Origin");
    return new TokenService(
        keys,
        schemas,
        permissions,
        clock,
        env.getRequiredProperty("auriga.iam.issuer"),
        Binder.get(env)
            .bind("auriga.iam.internal-secret-hashes", Bindable.mapOf(String.class, String.class))
            .orElse(Map.of()),
        issuerOrigins(env),
        auriga.iam.api.CredentialInstallationScope.from(access));
  }

  private static List<String> issuerOrigins(Environment env) {
    return Binder.get(env)
        .bind("auriga.links.allowed-origins", Bindable.listOf(String.class))
        .orElse(List.of());
  }

  @Bean
  @ConditionalOnMissingBean(SessionKv.class)
  SessionKv iamSessionKv(
      IamStore store,
      ContractSchemas schemas,
      Clock clock,
      org.springframework.beans.factory.ObjectProvider<io.nats.client.Connection> nats,
      Environment env) {
    SessionKv postgres = new PostgresSessionKv(store, schemas, clock);
    // Check flag before resolving Connection — getIfAvailable() would eagerly start NATS.
    if (!env.getProperty("auriga.iam.session-kv-nats", Boolean.class, true)) {
      return postgres;
    }
    io.nats.client.Connection connection = nats.getIfAvailable();
    if (connection == null) {
      return postgres;
    }
    return new CompositeSessionKv(store, postgres, new NatsSessionKv(connection, schemas), clock);
  }

  @Bean
  SessionManager iamSessions(
      IamStore store,
      SessionKv kv,
      TokenService tokens,
      Clock clock,
      @org.springframework.beans.factory.annotation.Qualifier("iamEventPublisher")
          org.springframework.beans.factory.ObjectProvider<EventPublisher> iamEvents,
      org.springframework.beans.factory.ObjectProvider<EventPublisher> events,
      AuditLogger audit) {
    return new SessionManager(
        store, kv, tokens, clock, iamEvents.getIfAvailable(events::getObject), audit);
  }

  @Bean
  IamGrpcSessions iamGrpcSessions(SessionManager sessions, Environment env) {
    if (env.getProperty("auriga.grpc.server.enabled", Boolean.class, false)) {
      String host = env.getProperty("auriga.grpc.server.host", "127.0.0.1");
      boolean loopback = Set.of("127.0.0.1", "::1", "0:0:0:0:0:0:0:1").contains(host);
      if (!loopback
          && (!env.containsProperty("auriga.grpc.server.tls-cert-chain")
              || !env.containsProperty("auriga.grpc.server.tls-private-key")
              || !env.containsProperty("auriga.grpc.server.tls-trust-cert-collection")))
        throw new IllegalStateException("IAM non-loopback gRPC requires mTLS");
    }
    return new IamGrpcSessions(sessions);
  }

  @Bean
  IamGrpcDevices iamGrpcDevices(
      IamStore store,
      SessionManager sessions,
      TokenService tokens,
      IamGrpcSessions transportGuard,
      IamManagedDevices managed,
      Clock clock,
      org.springframework.beans.factory.ObjectProvider<InstanceAiAuthorization> authorization) {
    var devices = new DeviceAccessAuthority(store, sessions, tokens);
    return new IamGrpcDevices(
        devices,
        new DeviceAiAccessAuthority(
                devices,
                tokens,
                authorization.getIfAvailable(
                    () ->
                        request -> {
                          throw new auriga.common.error.AurigaException(
                              auriga.common.error.CommonErrors.UNAVAILABLE);
                        }),
                clock)
            .managedModels(managed));
  }

  @Bean
  IamGrpcNetwork iamGrpcNetwork(NetworkAuthority authority, IamGrpcSessions transportGuard) {
    return new IamGrpcNetwork(authority);
  }

  @Bean
  IamGrpcNetworkAuthority iamGrpcNetworkAuthority(
      IamNetworkAuthority authority,
      IamGrpcSessions transportGuard,
      Clock clock,
      IamNetworkSourceAuthority sources,
      org.springframework.beans.factory.ObjectProvider<SharedMessages> shared) {
    return new IamGrpcNetworkAuthority(authority, clock, sources, shared.getIfAvailable());
  }

  @Bean
  StandardDevices iamStandardDevices(OAuthProvider oauth) {
    return oauth.standardDevices();
  }

  @Bean
  DevicePermissionAuthority iamDevicePermissionAuthority(
      IamStore store,
      SessionManager sessions,
      TokenService tokens,
      StandardDevices standard,
      org.springframework.beans.factory.ObjectProvider<InstanceAiAuthorization> authorization) {
    return new IamDevicePermissionAuthority(
        new DeviceAccessAuthority(store, sessions, tokens).standardDevices(standard),
        authorization.getIfAvailable(
            () ->
                request -> {
                  throw new auriga.common.error.AurigaException(
                      auriga.common.error.CommonErrors.UNAVAILABLE);
                }));
  }

  @Bean
  IamNetworkSourceAuthority iamNetworkSourceAuthority(
      IamStore store,
      IamNetworkAuthority network,
      SessionManager sessions,
      TokenService tokens,
      Clock clock,
      Environment env,
      org.springframework.beans.factory.ObjectProvider<InstanceAiAuthorization> authorization,
      StandardDevices standard) {
    return new IamNetworkSourceAuthority(
        store,
        network,
        new DeviceAccessAuthority(store, sessions, tokens).standardDevices(standard),
        authorization.getIfAvailable(
            () ->
                request -> {
                  throw new auriga.common.error.AurigaException(
                      auriga.common.error.CommonErrors.UNAVAILABLE);
                }),
        clock,
        IamNetworkSourceAuthority.Policy.from(env));
  }

  @Bean
  IamGrpcNetworkSources iamGrpcNetworkSources(
      IamNetworkSourceAuthority authority, IamGrpcSessions transportGuard) {
    return new IamGrpcNetworkSources(authority);
  }

  @Bean
  NetworkDirectory iamNetworkDirectory(
      IamStore store,
      SessionManager sessions,
      TokenService tokens,
      Clock clock,
      StandardDevices standard) {
    return new IamNetworkDirectory(
        store,
        sessions,
        new DeviceAccessAuthority(store, sessions, tokens).standardDevices(standard),
        clock);
  }

  @Bean
  IamGrpcNetworkDirectory iamGrpcNetworkDirectory(
      NetworkDirectory directory, IamGrpcSessions transportGuard) {
    return new IamGrpcNetworkDirectory(directory);
  }

  @Bean
  IamGrpcNetworkMail iamGrpcNetworkMail(
      IamStore store,
      SessionManager sessions,
      TokenService tokens,
      StandardDevices standard,
      Clock clock,
      IamGrpcSessions transportGuard) {
    return new IamGrpcNetworkMail(
        store, new DeviceAccessAuthority(store, sessions, tokens).standardDevices(standard), clock);
  }

  @Bean
  NetworkIngressCleanup networkIngressCleanup(IamStore store, Clock clock) {
    return new NetworkIngressCleanup(store, clock);
  }

  @Bean
  SystemNetwork systemNetwork(
      IamStore store,
      TokenService tokens,
      org.springframework.beans.factory.ObjectProvider<auriga.workspace.api.SharedDshAuthority>
          workspace,
      Clock clock) {
    return new SystemNetwork(store, tokens, workspace, clock);
  }

  @Bean
  IamNetworkAuthority iamNetworkAuthority(
      IamStore store,
      SessionManager sessions,
      TokenService tokens,
      AuditLogger audit,
      Clock clock,
      Environment env,
      StandardDevices standard) {
    return new IamNetworkAuthority(
        store,
        new DeviceAccessAuthority(store, sessions, tokens).standardDevices(standard),
        audit,
        clock,
        Set.copyOf(
            Binder.get(env)
                .bind("auriga.iam.network.server-audiences", Bindable.listOf(String.class))
                .orElse(List.of())));
  }

  @Bean
  IamNetworkClient iamNetworkClient(
      NetworkAuthority authority, IamStore store, Clock clock, Environment env) {
    return new IamNetworkClient(
        authority,
        store,
        clock,
        env.getProperty("auriga.iam.network.client-server-audience", ""),
        Set.copyOf(
            Binder.get(env)
                .bind("auriga.iam.network.server-audiences", Bindable.listOf(String.class))
                .orElse(List.of())));
  }

  @Bean
  IamAccounts iamAccounts(IamStore store) {
    return new IamAccounts(store);
  }

  @Bean
  IamManagedDevices iamManagedDevices(
      IamStore store,
      SessionManager sessions,
      TokenService tokens,
      Secrets secrets,
      Clock clock,
      org.springframework.beans.factory.ObjectProvider<auriga.workspace.api.ManagedInstanceBindings>
          bindings,
      org.springframework.beans.factory.ObjectProvider<InstanceAiAuthorization> authorization) {
    var managed =
        new IamManagedDevices(
            store,
            sessions,
            tokens,
            secrets,
            request -> bindings.getObject().get(request),
            request -> authorization.getObject().getEffectivePermissions(request),
            clock);
    sessions.managedValidator(managed::validSession);
    return managed;
  }

  @Bean
  IamGrpcManagedDevices iamGrpcManagedDevices(
      IamManagedDevices devices, IamGrpcSessions transportGuard) {
    return new IamGrpcManagedDevices(devices);
  }

  @Bean(destroyMethod = "shutdownNow")
  @ConditionalOnExpression("!${auriga.platform.combined:false}")
  @ConditionalOnProperty(name = "auriga.remote.workspace.target")
  io.grpc.ManagedChannel iamWorkspaceChannel(
      Environment env, auriga.common.grpc.AurigaClientInterceptor interceptor) {
    return auriga.common.grpc.GrpcChannels.openTls(
        auriga.common.grpc.GrpcChannels.target(env, "workspace"),
        Path.of(env.getRequiredProperty("auriga.iam.workspace-client-certificate-file")).toFile(),
        Path.of(env.getRequiredProperty("auriga.iam.workspace-client-key-file")).toFile(),
        Path.of(env.getRequiredProperty("auriga.iam.workspace-ca-file")).toFile(),
        interceptor);
  }

  @Bean
  @ConditionalOnExpression("!${auriga.platform.combined:false}")
  @ConditionalOnProperty(name = "auriga.remote.workspace.target")
  auriga.workspace.api.ManagedInstanceBindings remoteManagedInstanceBindings(
      @org.springframework.beans.factory.annotation.Qualifier("iamWorkspaceChannel")
          io.grpc.ManagedChannel channel) {
    return request ->
        auriga.common.grpc.GrpcErrors.call(
            () ->
                auriga.contracts.workspace.v1.ManagedInstanceBindingServiceGrpc.newBlockingStub(
                        channel)
                    .getManagedInstanceBinding(request));
  }

  @Bean
  IamInstanceAiTokens iamInstanceAiTokens(
      TokenService tokens,
      IamAccounts accounts,
      org.springframework.beans.factory.ObjectProvider<InstanceAiAuthorization> authorization) {
    return new IamInstanceAiTokens(
        tokens,
        accounts,
        authorization.getIfAvailable(
            () ->
                request -> {
                  throw new auriga.common.error.AurigaException(
                      auriga.common.error.CommonErrors.UNAVAILABLE);
                }));
  }

  @Bean
  @ConditionalOnProperty(prefix = "auriga.iam", name = "local-service-name")
  auriga.common.grpc.ServiceTokenProvider iamLocalServiceTokenProvider(
      TokenService tokens, Environment env) {
    return () ->
        tokens.issue(
            env.getRequiredProperty("auriga.iam.local-service-name"),
            env.getRequiredProperty("auriga.iam.local-service-secret"));
  }

  @Bean
  IamAccountEvents iamAccountEvents(IamStore store, SessionManager sessions) {
    return new IamAccountEvents(store, sessions);
  }

  @Bean
  EmergencyAccounts iamEmergencyAccounts(
      IamStore store, Secrets secrets, Clock clock, Environment env) {
    return new EmergencyAccounts(
        store,
        secrets,
        clock,
        env.getProperty("auriga.iam.emergency-remote-enabled", Boolean.class, false));
  }

  @Bean
  TeamAccounts iamTeamAccounts(
      IamStore store, Secrets secrets, Clock clock, EventPublisher events) {
    return new TeamAccounts(store, secrets, clock, events);
  }

  @Bean
  TeamPasskeys iamTeamPasskeys(
      IamStore store, Secrets secrets, Clock clock, EventPublisher events) {
    return new TeamPasskeys(store, secrets, clock, events);
  }

  @Bean
  QrChallenges iamQrChallenges(IamStore store, Clock clock) {
    return new QrChallenges(store, clock);
  }

  @Bean
  IdentityConnector teamAccountConnector(
      TeamAccounts accounts, TeamPasskeys passkeys, QrChallenges qr, TokenService tokens) {
    return new TeamAccountConnector(accounts, passkeys, qr, tokens.issuer());
  }

  @Bean
  IdentityConnector oidcConnector(
      @org.springframework.beans.factory.annotation.Value(
              "${auriga.iam.oidc.allow-local-http:false}")
          boolean allowLocalHttp,
      Clock clock) {
    return new OidcConnector(allowLocalHttp, clock);
  }

  @Bean
  @ConditionalOnMissingBean(IdentityPolicyHooks.class)
  IdentityPolicyHooks iamIdentityPolicyHooks(TeamAccounts accounts) {
    return new IdentityPolicyHooks() {
      @Override
      public boolean verifyMfa(UUID account, tools.jackson.databind.JsonNode input) {
        return accounts.verifyMfaInput(account, input);
      }
    };
  }

  public record RemoteRegistration(URI url, List<String> sharedKeys) {}

  @Bean(destroyMethod = "close")
  ConnectorRegistry iamConnectors(
      ContractSchemas schemas,
      Environment env,
      Clock clock,
      org.springframework.beans.factory.ObjectProvider<IdentityConnector> builtins)
      throws java.io.IOException {
    ConnectorRegistry registry = new ConnectorRegistry(schemas, List.of(new EmergencyConnector()));
    builtins.orderedStream().forEach(registry::register);
    registry.load(Path.of(env.getProperty("auriga.iam.plugins-directory", "plugins/identity")));
    for (RemoteRegistration remote :
        Binder.get(env)
            .bind("auriga.iam.remote-connectors", Bindable.listOf(RemoteRegistration.class))
            .orElse(List.of()))
      registry.register(
          new RemoteConnector(
              remote.url(),
              remote.sharedKeys().stream().map(k -> Base64.getDecoder().decode(k)).toList(),
              clock));
    return registry;
  }

  @Bean
  LoginManager iamLogin(
      IamStore store,
      Secrets secrets,
      ContractSchemas schemas,
      ConnectorRegistry registry,
      EmergencyAccounts emergency,
      TeamAccounts teamAccounts,
      SessionManager sessions,
      IdentityPolicyHooks hooks,
      @org.springframework.beans.factory.annotation.Qualifier("iamEventPublisher")
          org.springframework.beans.factory.ObjectProvider<EventPublisher> iamEvents,
      org.springframework.beans.factory.ObjectProvider<EventPublisher> events,
      AuditLogger audit,
      Clock clock,
      TokenService tokens,
      OAuthProvider nativeDevices,
      UacSessions uac) {
    var manager =
        new LoginManager(
            store,
            secrets,
            schemas,
            registry,
            emergency,
            teamAccounts,
            sessions,
            hooks,
            iamEvents.getIfAvailable(events::getObject),
            audit,
            clock,
            tokens.issuer());
    manager.nativeDevices(nativeDevices);
    manager.uacEstablished(uac::established);
    return manager;
  }

  @Bean
  ProviderManager iamProviders(
      IamStore store,
      ConnectorRegistry registry,
      Secrets secrets,
      AuditLogger audit,
      Clock clock,
      TokenService tokens) {
    return new ProviderManager(store, registry, secrets, audit, clock, tokens.issuer());
  }

  @Bean
  OAuthProvider iamOAuth(
      IamStore store,
      SessionManager sessions,
      TokenService tokens,
      Clock clock,
      Environment env,
      IamManagedDevices managedDevices,
      org.springframework.beans.factory.ObjectProvider<InstanceAiAuthorization> authorization) {
    var oauth =
        new OAuthProvider(
            store,
            sessions,
            tokens,
            clock,
            Binder.get(env)
                .bind("auriga.iam.clients", Bindable.listOf(OAuthClient.class))
                .orElse(List.of()),
            authorization.getIfAvailable(
                () ->
                    request -> {
                      throw new auriga.common.error.AurigaException(
                          auriga.common.error.CommonErrors.UNAVAILABLE);
                    }));
    oauth.managedDevices(managedDevices);
    return oauth;
  }

  @Bean
  auriga.contracts.deploymentconfig.DeploymentAccess iamDeploymentAccess(Environment env)
      throws java.io.IOException {
    return auriga.contracts.deploymentconfig.DeploymentAccess.load(
        java.nio.file.Files.readAllBytes(
            Path.of(env.getRequiredProperty("auriga.iam.deployment-access-file"))));
  }

  @Bean
  static org.springframework.beans.factory.config.BeanPostProcessor iamHopServerGuard(
      Environment env) {
    return new IamHopServerGuard(
        env.getProperty("auriga.iam.edge-hop.allow-loopback-http", Boolean.class, false));
  }

  @Bean
  RequestIdentity iamRequestIdentity(
      Environment env, auriga.contracts.deploymentconfig.DeploymentAccess access, IamStore store) {
    boolean loopbackHttp =
        env.getProperty("auriga.iam.edge-hop.allow-loopback-http", Boolean.class, false);
    if (!"none".equalsIgnoreCase(env.getProperty("server.forward-headers-strategy", "none")))
      throw new IllegalStateException("IAM edge hop requires raw transport peer and TLS state");
    if (!loopbackHttp
        && (!env.getProperty("server.ssl.enabled", Boolean.class, false)
            || !"need".equalsIgnoreCase(env.getProperty("server.ssl.client-auth", ""))
            || (!env.containsProperty("server.ssl.trust-store")
                && !env.containsProperty("server.ssl.trust-certificate"))))
      throw new IllegalStateException(
          "IAM HTTP edge hop requires TLS and client-auth=need with a client CA");
    var peers =
        Set.copyOf(
            Binder.get(env)
                .bind("auriga.iam.edge-hop.peer-addresses", Bindable.listOf(String.class))
                .orElse(List.of()));
    if (loopbackHttp
        && peers.stream().anyMatch(p -> !Set.of("127.0.0.1", "::1", "0:0:0:0:0:0:0:1").contains(p)))
      throw new IllegalStateException(
          "IAM insecure development hop must have only numeric loopback peers");
    RequestIdentity identity =
        new RequestIdentity(
            access,
            new RequestIdentity.Hop(
                peers, env.getProperty("auriga.iam.edge-hop.dns-san"), loopbackHttp));
    identity.uacStore(store);
    return identity;
  }

  @Bean
  @Order(0)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  SecurityFilterChain iamOAuthChain(HttpSecurity http) throws Exception {
    // Userinfo verifies third-party-audience tokens itself; common only accepts auriga tokens.
    http.securityMatcher("/oauth2/**", "/.well-known/openid-configuration", "/userinfo")
        .authorizeHttpRequests(a -> a.anyRequest().permitAll())
        .csrf(AbstractHttpConfigurer::disable)
        .requestCache(AbstractHttpConfigurer::disable)
        .sessionManagement(
            s ->
                s.sessionCreationPolicy(
                    org.springframework.security.config.http.SessionCreationPolicy.STATELESS));
    return http.build();
  }

  @Bean
  @Order(0)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  SecurityFilterChain iamUacInternalChain(
      HttpSecurity http,
      auriga.common.security.AccessTokenSettings settings,
      com.nimbusds.jose.jwk.source.JWKSource<com.nimbusds.jose.proc.SecurityContext> source,
      auriga.common.security.ProblemSecurityHandlers handlers)
      throws Exception {
    http.securityMatcher("/api/iam/v1/internal/uac/**");
    return auriga.common.security.AurigaWebSecurity.build(
        http,
        auriga.common.security.AccessTokenDecoders.createInternal(settings, source),
        handlers,
        List.of(),
        null);
  }

  @Bean
  @Order(1)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  SecurityFilterChain iamApiChain(
      HttpSecurity http,
      org.springframework.security.oauth2.jwt.JwtDecoder decoder,
      auriga.common.security.ProblemSecurityHandlers handlers,
      auriga.common.autoconfigure.AurigaProperties properties,
      org.springframework.beans.factory.ObjectProvider<
              org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping>
          mappings)
      throws Exception {
    // Scope to IAM HTTP surface so combined assemblies can also register orgApiChain.
    http.securityMatcher("/api/iam/**");
    return auriga.common.security.AurigaWebSecurity.build(
        http,
        decoder,
        handlers,
        properties.getSecurity().getPublicPaths(),
        auriga.common.security.EndpointAuthorizationCheck.publicEndpoints(mappings));
  }
}
