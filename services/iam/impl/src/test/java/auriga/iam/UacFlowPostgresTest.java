package auriga.iam;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import auriga.common.audit.AuditLogger;
import auriga.common.audit.OutboxAuditLogger;
import auriga.common.context.RequestContext;
import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.events.EventPublisher;
import auriga.common.events.EventSchemas;
import auriga.common.events.OutboxEventPublisher;
import auriga.common.persistence.*;
import auriga.common.security.*;
import auriga.iam.api.IdentityPolicyHooks;
import auriga.iam.api.PermissionResolver;
import auriga.testsupport.PostgresExtension;
import com.sun.net.httpserver.HttpServer;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.Supplier;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.env.MockEnvironment;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

@ExtendWith(PostgresExtension.class)
class UacFlowPostgresTest {
  static IamStore store;

  @BeforeAll
  static void migrate() {
    var roles =
        PostgresExtension.serviceRoles(UacFlowPostgresTest.class, "flow_owner", "flow_app", "iam");
    CommonMigrations.migrate(roles.owner().dataSource(), "iam");
    CommonMigrations.serviceFlyway(
            Flyway.configure()
                .dataSource(roles.owner().dataSource())
                .schemas("iam")
                .locations("classpath:db/iam")
                .load())
        .migrate();
    store =
        new IamStore(
            new JdbcTemplate(roles.runtime().dataSource()),
            new TenantTransactionManager(roles.runtime().dataSource()));
  }

  static final class Time extends Clock {
    final AtomicReference<Instant> now =
        new AtomicReference<>(Instant.parse("2026-01-01T00:00:00Z"));

    public ZoneId getZone() {
      return ZoneOffset.UTC;
    }

    public Clock withZone(ZoneId zone) {
      return this;
    }

    public Instant instant() {
      return now.get();
    }

    void advance(long seconds) {
      now.updateAndGet(t -> t.plusSeconds(seconds));
    }
  }

  static final class Fixture implements AutoCloseable {
    final UUID tenant = UUID.randomUUID(), account = UUID.randomUUID();
    final Time time = new Time();
    final AuditLogger audit = mock(AuditLogger.class);
    final EventPublisher events = mock(EventPublisher.class);
    final HttpServer server;
    final String origin, provider;
    final SessionManager sessions;
    final UacSessions uac;
    final UacFlow flow;
    final UacWorker worker;
    final LoginManager login;
    final TeamAccounts team;
    final Secrets secrets;
    final IdentityPolicyHooks hooks = mock(IdentityPolicyHooks.class);
    final AtomicInteger scans = new AtomicInteger(),
        departments = new AtomicInteger(),
        verifications = new AtomicInteger();
    final AtomicInteger departmentStatus = new AtomicInteger(200),
        verifyStatus = new AtomicInteger(200);
    final AtomicReference<JsonNode> departmentBody =
        new AtomicReference<>(
            Json.object(
                "ok",
                true,
                "rows",
                List.of(Json.object("employee", "001Ab", "department", "Test department"))));
    final AtomicReference<JsonNode> verifyBody = new AtomicReference<>();
    final AtomicReference<String> scanState = new AtomicReference<>("success");
    final AtomicReference<String> scanEmployee = new AtomicReference<>("001Ab"),
        expectedVerifyAccount = new AtomicReference<>("001Ab");
    final AtomicReference<CountDownLatch> verifyEntered = new AtomicReference<>(),
        verifyRelease = new AtomicReference<>();
    final String token = Secrets.random(), replacement = Secrets.random();
    final String envelopeKey = UacProviderPostgresTest.key();

    final SigningKeys portalKeys;
    final TokenService portalSigner;
    final AtomicReference<Set<String>> portalPermissions =
        new AtomicReference<>(Set.of("resource.packages.read"));

    Fixture(String strategy, int retries) throws Exception {
      this(strategy, retries, false);
    }

    Fixture(String strategy, int retries, boolean signPortalTokens) throws Exception {
      if (signPortalTokens) {
        var key =
            new com.nimbusds.jose.jwk.gen.ECKeyGenerator(com.nimbusds.jose.jwk.Curve.P_256)
                .keyID(UUID.randomUUID().toString())
                .generate();
        portalKeys = mock(SigningKeys.class);
        when(portalKeys.current()).thenReturn(key);
        when(portalKeys.jwks())
            .thenReturn(Json.object("keys", List.of(Json.read(key.toPublicJWK().toJSONString()))));
        var resolver = mock(PermissionResolver.class);
        when(resolver.resolve(tenant, account.toString(), "portal"))
            .thenAnswer(i -> portalPermissions.get());
        when(resolver.resolve(tenant, account.toString(), "device"))
            .thenReturn(Set.of("auriga.connect.collab.use"));
        portalSigner =
            new TokenService(
                portalKeys,
                new ContractSchemas(),
                resolver,
                time,
                "https://portal.example.com",
                Map.of());
      } else {
        portalKeys = null;
        portalSigner = mock(TokenService.class);
      }
      server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
      origin = "http://127.0.0.1:" + server.getAddress().getPort();
      verifyBody.set(
          Json.object(
              "code",
              Json.object("code", "0000"),
              "bo",
              Json.object("code", "0000", "user", "001Ab", "token", replacement)));
      server.createContext(
          "/",
          exchange -> {
            JsonNode request = Json.MAPPER.readTree(exchange.getRequestBody().readAllBytes());
            JsonNode response;
            int status = 200;
            switch (exchange.getRequestURI().getPath()) {
              case "/qr" -> {
                scans.incrementAndGet();
                assertEquals(32, request.path("first").asString().length());
                response =
                    Json.object(
                        "state", scanState.get(), "employee", scanEmployee.get(), "token", token);
              }
              case "/department" -> {
                departments.incrementAndGet();
                status = departmentStatus.get();
                response = departmentBody.get();
              }
              case "/verify" -> {
                verifications.incrementAndGet();
                assertTrue(request.has("clientIP"));
                assertEquals(expectedVerifyAccount.get(), request.path("account").asString());
                if (verifyEntered.get() != null) verifyEntered.get().countDown();
                if (verifyRelease.get() != null)
                  try {
                    assertTrue(verifyRelease.get().await(15, TimeUnit.SECONDS));
                  } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                  }
                status = verifyStatus.get();
                response = verifyBody.get();
              }
              default -> throw new AssertionError();
            }
            if (status == 0) {
              exchange.close();
              return;
            }
            byte[] bytes = response.toString().getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(status, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
          });
      server.start();
      var adapter = spy(new UacConfiguredAdapter(UacConfiguredAdapterTest.settings(origin), true));
      doAnswer(
              i -> {
                store.requireTransactionReleased();
                return i.callRealMethod();
              })
          .when(adapter)
          .scan(any(), any());
      doAnswer(
              i -> {
                store.requireTransactionReleased();
                return i.callRealMethod();
              })
          .when(adapter)
          .verify(any(), any());
      doAnswer(
              i -> {
                store.requireTransactionReleased();
                return i.callRealMethod();
              })
          .when(adapter)
          .verifyProof(any(), any());
      doAnswer(
              i -> {
                store.requireTransactionReleased();
                return i.callRealMethod();
              })
          .when(adapter)
          .department(any(), any(), anyString());
      secrets = new Secrets(UacProviderPostgresTest.key());
      var registry = new ConnectorRegistry(new ContractSchemas(), List.of(adapter));
      var providers =
          new ProviderManager(store, registry, secrets, audit, time, "https://portal.example.com");
      sessions =
          new SessionManager(store, mock(SessionKv.class), portalSigner, time, events, audit);
      var config = new UacProviderService(store, providers, adapter, sessions, audit, time);
      var policy =
          new UacRevalidationConfiguration(
              new MockEnvironment()
                  .withProperty("auriga.iam.uac.revalidation.strategy", strategy)
                  .withProperty("auriga.iam.uac.revalidation.max-retries", "" + retries)
                  .withProperty("auriga.iam.uac.revalidation.retry-interval-seconds", "5"));
      var cipher =
          new UacCredentialCipher(
              new ContractSchemas(),
              Json.object(
                  "activeKeyId", "initial", "decryptKeyIds", List.of("initial"), "revision", 0),
              Map.of("initial", envelopeKey));
      uac = new UacSessions(store, cipher, adapter, providers, sessions, time, policy);
      uac.installTelemetry(
          new UacTelemetry(
              store, new UacDiagnosticSettings(store, config, audit, time), audit, time));
      when(hooks.uacMember(any()))
          .thenReturn(Optional.of(new IdentityPolicyHooks.UacMember("Test member", "member")));
      team = new TeamAccounts(store, secrets, time, events);
      login =
          new LoginManager(
              store,
              secrets,
              new ContractSchemas(),
              registry,
              mock(EmergencyAccounts.class),
              team,
              sessions,
              hooks,
              events,
              audit,
              time,
              "https://portal.example.com");
      login.uacEstablished(uac::established);
      provider =
          call(
              () -> {
                String id =
                    providers
                        .create(
                            Json.object(
                                "connectorType",
                                "uac",
                                "display",
                                Json.object("name", Json.object("en", "Company")),
                                "config",
                                Json.object(),
                                "admission",
                                Json.object("mode", "invite_only", "mfa", "never")))
                        .path("id")
                        .asString();
                String etag = store.tx(() -> UacProviderService.etag(config.row(id, false)));
                config.put(
                    id,
                    Json.object("enabled", true, "baseUrl", origin, "systemCode", "test-system"),
                    etag);
                store.tx(
                    () -> {
                      store.insert(
                          "account",
                          account.toString(),
                          Json.object(
                              "accountId",
                              account.toString(),
                              "status",
                              "active",
                              "displayName",
                              "Test member",
                              "memberType",
                              "member"),
                          null);
                      store.insert(
                          "identity",
                          id + ":001Ab",
                          Json.object(
                              "providerId",
                              id,
                              "accountId",
                              account.toString(),
                              "subject",
                              "001Ab"),
                          null);
                      return null;
                    });
                return id;
              });
      flow = new UacFlow(store, config, providers, adapter, uac, login, sessions, time);
      worker = new UacWorker(uac, audit);
    }

    <T> T call(Supplier<T> action) {
      return TenantContext.call(tenant, action::get);
    }

    UacFlow.Created begin() {
      return call(
          () ->
              flow.create(
                  Json.object("providerId", provider),
                  "portal",
                  "https://portal.example.com",
                  "127.0.0.1",
                  null,
                  null));
    }

    LoginManager.Result complete(UacFlow.Created c) {
      return call(
          () ->
              flow.complete(
                  c.challenge().path("id").asString(),
                  c.binding(),
                  "portal",
                  "https://portal.example.com"));
    }

    LoginManager.Result login() {
      var c = begin();
      call(() -> worker.runOnce());
      return complete(c);
    }

    ObjectNode session(String id) {
      return call(() -> store.tx(() -> store.byId("session", id, false)));
    }

    int run() {
      return call(() -> worker.runOnce());
    }

    AurigaPrincipal principal(String session) {
      return new AurigaPrincipal(
          account.toString(),
          tenant,
          PrincipalType.USER,
          TokenContext.PORTAL,
          session,
          null,
          "member",
          List.of(),
          Set.of(),
          time.instant(),
          null,
          UUID.randomUUID().toString());
    }

    ObjectNode read(String id) {
      return call(() -> store.tx(() -> uac.credentials(principal(id))));
    }

    public void close() {
      if (verifyRelease.get() != null) verifyRelease.get().countDown();
      worker.destroy();
      server.stop(0);
    }
  }

  static final class NativeApi {
    final Fixture f;
    final OAuthProvider oauth;
    final TokenService tokens;
    final SigningKeys keys;
    final org.springframework.test.web.servlet.MockMvc mvc;
    final String origin;
    String sid, access, refresh, device, cookie, deviceCode;

    NativeApi(Fixture f) throws Exception {
      this.f = f;
      if (f.portalKeys != null) {
        keys = f.portalKeys;
        tokens = f.portalSigner;
      } else {
        var key =
            new com.nimbusds.jose.jwk.gen.ECKeyGenerator(com.nimbusds.jose.jwk.Curve.P_256)
                .keyID(UUID.randomUUID().toString())
                .generate();
        keys = mock(SigningKeys.class);
        when(keys.current()).thenReturn(key);
        when(keys.jwks())
            .thenReturn(Json.object("keys", List.of(Json.read(key.toPublicJWK().toJSONString()))));
        var permissions = mock(PermissionResolver.class);
        when(permissions.resolve(f.tenant, f.account.toString(), "device"))
            .thenReturn(Set.of("auriga.connect.collab.use"));
        tokens =
            new TokenService(
                keys,
                new ContractSchemas(),
                permissions,
                f.time,
                "https://portal.example.com",
                Map.of());
      }
      oauth =
          new OAuthProvider(
              store,
              f.sessions,
              tokens,
              f.time,
              List.of(
                  new OAuthClient(
                      "inline-test",
                      f.tenant,
                      null,
                      Set.of(),
                      Set.of("auriga.connect"),
                      Set.of(OAuthProvider.DEVICE, "refresh_token"),
                      true,
                      true)));
      f.login.nativeDevices(oauth);
      var tree =
          Json.read(
              java.nio.file.Files.readString(
                  java.nio.file.Path.of(
                      "../../../contracts/deployment/fixtures/domain-proxy.json")));
      tree.put("tenantId", f.tenant.toString());
      var config =
          auriga.contracts.deploymentconfig.DeploymentAccess.load(
              tree.toString().getBytes(StandardCharsets.UTF_8));
      var identity =
          new RequestIdentity(config, new RequestIdentity.Hop(Set.of("127.0.0.1"), null, true));
      origin = config.portalUrl();
      mvc =
          org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(
                  new OAuthController(oauth, keys, identity, store, f.sessions),
                  new StandardDeviceController(oauth, identity))
              .setControllerAdvice(
                  new auriga.common.error.ProblemExceptionHandler(
                      new auriga.common.error.Problems(
                          new auriga.common.error.ErrorMessages(List.of(), Locale.ENGLISH))))
              .build();
    }

    void connect() {
      String verifier = Secrets.random();
      var body =
          Json.object(
              "providerId",
              f.provider,
              "nativeConnect",
              Json.object(
                  "clientId",
                  "inline-test",
                  "codeChallenge",
                  OAuthProvider.challenge(verifier),
                  "codeChallengeMethod",
                  "S256"));
      var challenge = f.call(() -> f.flow.create(body, "portal", origin, "127.0.0.1", null, null));
      f.run();
      var issuedSession =
          TokenService.withSigningKey(f.portalSigner, () -> f.complete(challenge)).session();
      sid = issuedSession.session().path("id").asString();
      cookie = issuedSession.cookie();
      deviceCode = challenge.challenge().path("nativeDevice").path("deviceCode").asString();
      var issued =
          f.call(
              () ->
                  oauth.token(
                      Map.of(
                          "client_id",
                          "inline-test",
                          "grant_type",
                          OAuthProvider.DEVICE,
                          "device_code",
                          deviceCode,
                          "code_verifier",
                          verifier)));
      access = issued.path("access_token").asString();
      refresh = issued.path("refresh_token").asString();
      device = tokens.verify(access).path("did").asString();
      f.run();
    }

    ObjectNode request(
        org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder request,
        int status)
        throws Exception {
      var result =
          mvc.perform(
                  request
                      .header("Host", URI.create(origin).getRawAuthority())
                      .header("X-Auriga-Entry-Origin", origin)
                      .header("X-Auriga-Entry-Role", "portal")
                      .header("X-Auriga-Client-IP", "192.0.2.11"))
              .andReturn()
              .getResponse();
      assertEquals(status, result.getStatus());
      return Json.read(result.getContentAsString());
    }

    ObjectNode refresh(String token, int status) throws Exception {
      return request(
          org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post("/oauth2/token")
              .contentType(org.springframework.http.MediaType.APPLICATION_FORM_URLENCODED)
              .param("client_id", "inline-test")
              .param("grant_type", "refresh_token")
              .param("refresh_token", token),
          status);
    }

    void identity(String endpoint, String bearer, int status) throws Exception {
      request(
          org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(
                  "/api/iam/v1/me/" + endpoint)
              .header("Authorization", "Bearer " + bearer),
          status);
    }

    void outage(String strategy, int http) {
      f.departmentStatus.set(http);
      f.verifyStatus.set(http);
      f.time.advance(7231);
      f.run();
      if ("token-verify".equals(strategy)) {
        f.time.advance(5);
        f.run();
      }
    }
  }

  @ParameterizedTest
  @CsvSource({
    "token-verify,503",
    "department,503",
    "department,429",
    "token-verify,0",
    "department,0"
  })
  void approvedDesktopStopsThenRecoversOnOriginalGrantOverHttp(String strategy, int upstream)
      throws Exception {
    try (var f = new Fixture(strategy, 1, true)) {
      // Keep the backing session live across the independent three-day access token limit.
      f.call(
          () ->
              store.tx(
                  () -> {
                    var provider = store.get("idp_provider", f.provider, true);
                    provider.withObject("/admission").put("idleTimeoutSeconds", 345600);
                    store.save("idp_provider", provider);
                    return null;
                  }));
      var api = new NativeApi(f);
      api.connect();
      api.identity("device-profile", api.access, 200);
      assertTrue(
          f.portalSigner
              .verify(f.session(api.sid).path("accessToken").asString())
              .path("perms")
              .toString()
              .contains("resource.packages.read"));
      var originalIdle = f.session(api.sid).path("idleExpiresAt");
      api.outage(strategy, upstream);
      assertEquals(Instant.EPOCH.toString(), f.session(api.sid).path("idleExpiresAt").asString());
      assertTrue(f.session(api.sid).has("uacRecoveryIdleExpiresAt"));
      for (String endpoint : List.of("device-session", "device-profile"))
        api.identity(endpoint, api.access, 503);
      api.refresh(api.refresh, 503);
      var otherTenant = UUID.randomUUID();
      assertEquals(
          "common.forbidden",
          assertThrows(
                  AurigaException.class,
                  () ->
                      TenantContext.call(
                          otherTenant, () -> api.oauth.nativeIdentity(api.access, true)))
              .errorCode()
              .code());
      assertEquals(
          "iam.invalid_client",
          assertThrows(
                  AurigaException.class,
                  () ->
                      TenantContext.call(
                          otherTenant,
                          () ->
                              api.oauth.token(
                                  Map.of(
                                      "grant_type",
                                      "refresh_token",
                                      "client_id",
                                      "inline-test",
                                      "refresh_token",
                                      api.refresh))))
              .errorCode()
              .code());
      assertEquals("invalid_grant", api.refresh(Secrets.random(), 400).path("error").asString());
      assertNull(
          f.call(
              () -> new DeviceAccessAuthority(store, f.sessions, api.tokens).access(api.access)));
      assertThrows(AurigaException.class, () -> f.read(api.sid));
      if (upstream == 503) {
        // Only the access token expires during this extended outage.
        f.time.advance(TokenService.ACCESS_TTL_SECONDS);
        api.identity("device-session", api.access, 401);
      } else {
        // The old signed role is still unexpired; correct permissions must come from a
        // fresh projection after suspension, even on a brief outage.
        f.time.advance(30);
        var previous = f.portalSigner.verify(f.session(api.sid).path("accessToken").asString());
        assertTrue(previous.path("perms").toString().contains("resource.packages.read"));
      }
      api.refresh(api.refresh, 503);
      f.portalPermissions.set(Set.of());
      f.call(
          () -> {
            f.sessions.permissionsChanged(f.account.toString());
            return null;
          });
      f.verifyStatus.set(200);
      f.departmentStatus.set(200);
      f.run();
      assertFalse(f.session(api.sid).has("uacRecoveryIdleExpiresAt"));
      assertEquals(originalIdle, f.session(api.sid).path("idleExpiresAt"));
      var renewed = api.refresh(api.refresh, 200);
      var introspected =
          f.call(
              () ->
                  f.sessions.introspect(
                      auriga.contracts.iam.v1.IntrospectSessionRequest.newBuilder()
                          .setSessionToken(api.cookie)
                          .setAudience(
                              auriga.contracts.iam.v1.SessionAudience.SESSION_AUDIENCE_PORTAL)
                          .build()));
      assertTrue(introspected.getActive());
      assertTrue(f.portalSigner.verify(introspected.getAccessToken()).path("perms").isEmpty());
      assertEquals(
          introspected.getAccessToken(), f.session(api.sid).path("accessToken").asString());
      String access = renewed.path("access_token").asString();
      assertEquals(api.device, api.tokens.verify(access).path("did").asString());
      api.identity("device-profile", access, 200);
      assertEquals(1, f.call(() -> store.tx(() -> store.all("device").size())));
      f.call(
          () -> {
            f.sessions.revokeOne(f.session(api.sid), "security");
            return null;
          });
      api.identity("device-profile", access, 401);
      api.refresh(renewed.path("refresh_token").asString(), 400);
    }
  }

  @Test
  void overdueDesktopGroupLargerThanOneBatchCannotStarveItsLastSource() throws Exception {
    try (var f = new Fixture("token-verify", 0)) {
      var api = new NativeApi(f);
      api.connect();
      List<String> ids =
          f.call(
              () ->
                  store.tx(
                      () -> {
                        var group = new ArrayList<>(List.of(api.sid));
                        var original = store.byId("session", api.sid, false);
                        var device = store.get("device", api.device, false);
                        var probe = store.get("uac_job", "revalidate:" + api.sid, false);
                        for (int i = 1; i <= 50; i++) {
                          var session = original.deepCopy();
                          var row =
                              store.insert(
                                  "session",
                                  Secrets.hash(Secrets.random()),
                                  session,
                                  Instant.parse(session.path("expiresAt").asString()));
                          String id = row.path("id").asString();
                          long generation = i + 1;
                          row.put("sessionId", id);
                          row.put("authGeneration", generation);
                          row.withObject("/uacSessionBinding")
                              .put("sourceSessionId", id)
                              .put("authGeneration", generation);
                          if (i == 50)
                            row.put(
                                "nextRevalidateAt",
                                Instant.parse(row.path("nextRevalidateAt").asString())
                                    .plusSeconds(1)
                                    .toString());
                          store.save("session", row);
                          String did = UUID.randomUUID().toString();
                          var bound = device.deepCopy().put("deviceId", did).put("sessionId", id);
                          bound.set("uacSessionBinding", row.path("uacSessionBinding"));
                          store.insert("device", did, bound, null);
                          var job =
                              probe
                                  .deepCopy()
                                  .put("sessionId", id)
                                  .put("authGeneration", generation);
                          job.set("nextRevalidateAt", row.path("nextRevalidateAt"));
                          store.insert("uac_job", "revalidate:" + id, job, null);
                          group.add(id);
                        }
                        return group;
                      }));
      f.verifyStatus.set(503);
      f.time.advance(7232);
      f.run();
      for (var id : ids) assertTrue(f.session(id).has("uacRecoveryIdleExpiresAt"), id);
      f.time.advance(30);
      f.run();
      for (var id : ids)
        assertTrue(
            Instant.parse(f.session(id).path("uacRecoveryProbeAt").asString())
                .isAfter(f.time.instant()),
            id);
      f.verifyStatus.set(200);
      f.time.advance(30);
      f.run();
      for (var id : ids) {
        assertFalse(f.session(id).has("uacRecoveryIdleExpiresAt"), id);
        assertTrue(f.session(id).has("lastRevalidatedAt"), id);
      }
    }
  }

  @Test
  void exchangedDeviceCodeIsNeverTreatedAsRefreshReplay() throws Exception {
    try (var f = new Fixture("department", 0)) {
      var api = new NativeApi(f);
      api.connect();
      assertEquals("invalid_grant", api.refresh(api.deviceCode, 400).path("error").asString());
      api.identity("device-session", api.access, 200);
      api.outage("department", 503);
      assertEquals("invalid_grant", api.refresh(api.deviceCode, 400).path("error").asString());
      api.refresh(api.refresh, 503);
      f.departmentStatus.set(200);
      f.time.advance(30);
      f.run();
      var successor = api.refresh(api.refresh, 200);
      api.identity("device-session", successor.path("access_token").asString(), 200);
      assertFalse(f.session(api.sid).path("revoked").asBoolean());
    }
  }

  @ParameterizedTest
  @ValueSource(strings = {"transport", "oversized", "rejected", "expiredLeaseSuccess"})
  void currentHttpFailureAtDeadlineDeterminesRecovery(String outcome) throws Exception {
    try (var f = new Fixture("token-verify", 1)) {
      var api = new NativeApi(f);
      api.connect();
      var healthy = f.verifyBody.get();
      var oversized = Json.object("padding", "x".repeat(UacTokenVerification.MAX_BODY));
      boolean transport = outcome.equals("transport");
      boolean lostLease = outcome.equals("expiredLeaseSuccess");
      boolean recoverable = transport || lostLease;
      f.verifyStatus.set(transport ? 200 : 503);
      f.verifyBody.set(transport ? oversized : healthy);
      f.time.advance(7231);
      f.run();
      f.verifyStatus.set(transport ? 503 : 200);
      f.verifyBody.set(
          switch (outcome) {
            case "oversized" -> oversized;
            case "rejected" ->
                Json.object(
                    "code", Json.object("code", "rejected"), "bo", Json.object("code", "0000"));
            default -> healthy;
          });
      f.verifyEntered.set(new CountDownLatch(1));
      f.verifyRelease.set(new CountDownLatch(1));
      f.time.advance(5);
      var worker = CompletableFuture.supplyAsync(f::run);
      var other = new UacWorker(f.uac, f.audit);
      try {
        assertTrue(f.verifyEntered.get().await(10, TimeUnit.SECONDS));
        f.time.advance(4);
        f.call(other::runOnce);
        assertEquals(Instant.EPOCH.toString(), f.session(api.sid).path("idleExpiresAt").asString());
        assertFalse(f.session(api.sid).path("revoked").asBoolean());
        api.refresh(api.refresh, 503);
        if (lostLease) {
          f.time.advance(35);
          f.call(other::runOnce);
          assertTrue(f.session(api.sid).has("uacRecoveryProbeAt"));
        }
      } finally {
        f.verifyRelease.get().countDown();
        other.destroy();
      }
      worker.get(15, TimeUnit.SECONDS);
      assertEquals(recoverable, f.session(api.sid).has("uacRecoveryIdleExpiresAt"));
      assertEquals(!recoverable, f.session(api.sid).path("revoked").asBoolean());
      api.refresh(api.refresh, recoverable ? 503 : 400);
      f.verifyStatus.set(200);
      f.verifyBody.set(healthy);
      f.time.advance(30);
      f.run();
      api.refresh(api.refresh, recoverable ? 200 : 400);
    }
  }

  @Test
  void explicitCompanyRejectionAtRetryDeadlineStillRevokesPortalSource() throws Exception {
    try (var f = new Fixture("token-verify", 1)) {
      String sid = f.login().session().session().path("id").asString();
      f.run();
      f.verifyBody.set(Json.object("missing", "codes"));
      f.time.advance(7231);
      f.run();
      f.verifyBody.set(
          Json.object("code", Json.object("code", "rejected"), "bo", Json.object("code", "0000")));
      f.verifyEntered.set(new CountDownLatch(1));
      f.verifyRelease.set(new CountDownLatch(1));
      f.time.advance(5);
      var worker = CompletableFuture.supplyAsync(f::run);
      try {
        assertTrue(f.verifyEntered.get().await(10, TimeUnit.SECONDS));
        f.time.advance(4);
      } finally {
        f.verifyRelease.get().countDown();
      }
      worker.get(15, TimeUnit.SECONDS);
      assertTrue(f.session(sid).path("revoked").asBoolean());
      assertThrows(AurigaException.class, () -> f.read(sid));
    }
  }

  @ParameterizedTest
  @CsvSource({"department,200", "department,403", "token-verify,200", "token-verify,403"})
  void malformedOversizedResponseDoesNotSuspendNativeDevice(String strategy, int status)
      throws Exception {
    try (var f = new Fixture(strategy, 1)) {
      var api = new NativeApi(f);
      api.connect();
      var oversized = Json.object("padding", "x".repeat(UacTokenVerification.MAX_BODY));
      if ("department".equals(strategy)) f.departmentBody.set(oversized);
      else f.verifyBody.set(oversized);
      api.outage(strategy, status);
      assertTrue(f.session(api.sid).path("revoked").asBoolean());
      assertEquals("invalid_grant", api.refresh(api.refresh, 400).path("error").asString());
    }
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "before",
        "during",
        "inflight",
        "logout",
        "disabled",
        "idle",
        "absolute",
        "rejected",
        "mismatch",
        "departmentRejected",
        "departmentMismatch",
        "replay",
        "binding"
      })
  void suspendedDesktopCannotUndoAuthorityLoss(String reason) throws Exception {
    String strategy = reason.startsWith("department") ? "department" : "token-verify";
    try (var f = new Fixture(strategy, 1)) {
      var api = new NativeApi(f);
      api.connect();
      String predecessor = api.refresh;
      if ("replay".equals(reason)) {
        api.refresh = api.refresh(predecessor, 200).path("refresh_token").asString();
        assertNotEquals(predecessor, api.refresh);
      }
      Runnable revoke =
          () ->
              f.call(
                  () -> {
                    f.sessions.revokeOne(f.session(api.sid), "security");
                    return null;
                  });
      if ("before".equals(reason)) revoke.run();
      api.outage(strategy, 503);
      if (!"before".equals(reason)) assertTrue(f.session(api.sid).has("uacRecoveryIdleExpiresAt"));
      f.verifyStatus.set(200);
      f.departmentStatus.set(200);
      f.time.advance(30);
      switch (reason) {
        case "during" -> revoke.run();
        case "replay" -> {
          assertEquals("invalid_grant", api.refresh(predecessor, 400).path("error").asString());
          assertTrue(f.session(api.sid).path("revoked").asBoolean());
        }
        case "inflight" -> {
          f.verifyEntered.set(new CountDownLatch(1));
          f.verifyRelease.set(new CountDownLatch(1));
          var pending = CompletableFuture.supplyAsync(f::run);
          try {
            assertTrue(f.verifyEntered.get().await(10, TimeUnit.SECONDS));
            revoke.run();
          } finally {
            f.verifyRelease.get().countDown();
          }
          pending.get(15, TimeUnit.SECONDS);
        }
        case "logout" ->
            f.call(
                () -> api.oauth.revoke(Map.of("client_id", "inline-test", "token", api.refresh)));
        case "disabled" ->
            f.call(
                () ->
                    store.tx(
                        () -> {
                          var account = store.get("account", f.account.toString(), true);
                          account.put("status", "inactive");
                          store.save("account", account);
                          return null;
                        }));
        case "departmentRejected" -> f.departmentBody.set(Json.object("ok", false));
        case "departmentMismatch" ->
            f.departmentBody.set(
                Json.object(
                    "ok",
                    true,
                    "rows",
                    List.of(Json.object("employee", "different", "department", "Test"))));
        case "binding" ->
            f.call(
                () ->
                    store.tx(
                        () -> {
                          var device = store.get("device", api.device, true);
                          device.withObject("/uacSessionBinding").put("authGeneration", 99999);
                          store.save("device", device);
                          return null;
                        }));
        case "idle" -> f.time.advance(86400);
        case "absolute" -> f.time.advance(604800);
        case "rejected" ->
            f.verifyBody.set(
                Json.object(
                    "code", Json.object("code", "rejected"), "bo", Json.object("code", "0000")));
        case "mismatch" ->
            ((ObjectNode) f.verifyBody.get()).withObject("/bo").put("user", "different");
      }
      f.run();
      assertEquals("invalid_grant", api.refresh(api.refresh, 400).path("error").asString());
      api.identity("device-session", api.access, 401);
    }
  }

  @ParameterizedTest
  @CsvSource({
    "never,false", "new_device,false", "always,false",
    "never,true", "new_device,true", "always,true"
  })
  void nativeUacUsesItsOwnPkceGrantWithoutPlatformAuthenticator(String policy, boolean proof)
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String verifier = Secrets.random();
      var api = new NativeApi(f);
      var oauth = api.oauth;
      var tokens = api.tokens;
      f.call(
          () ->
              store.tx(
                  () -> {
                    var row = store.get("idp_provider", f.provider, true);
                    row.withObject("/admission").put("mfa", policy);
                    store.save("idp_provider", row);
                    return null;
                  }));
      var request =
          Json.object(
              "providerId",
              f.provider,
              "nativeConnect",
              Json.object(
                  "clientId",
                  "inline-test",
                  "codeChallenge",
                  OAuthProvider.challenge(verifier),
                  "codeChallengeMethod",
                  "S256"));
      if (proof)
        request.set(
            "uacProof",
            Json.object(
                "empNo",
                "001Ab",
                "token",
                f.token,
                "nonce",
                Secrets.random(),
                "issuedAt",
                f.time.instant().toString()));
      var created =
          f.call(
              () ->
                  f.flow.create(
                      request, "portal", "https://portal.example.com", "127.0.0.1", null, null));
      if (proof) {
        for (int i = 0; i < 3; i++) {
          var repeat =
              f.call(
                  () ->
                      f.flow.create(
                          request,
                          "portal",
                          "https://portal.example.com",
                          "127.0.0.1",
                          created.binding(),
                          null));
          assertEquals(created.challenge(), repeat.challenge());
          assertEquals(created.binding(), repeat.binding());
        }
        assertEquals(1, f.verifications.get());
        assertEquals(0, f.scans.get());
        f.call(
            () ->
                store.tx(
                    () -> {
                      assertEquals(0, store.all("device").size());
                      var stored =
                          store.byId(
                              "uac_challenge", created.challenge().path("id").asString(), false);
                      assertFalse(stored.toString().contains(f.token));
                      assertFalse(stored.toString().contains(f.replacement));
                      assertFalse(stored.toString().contains(created.binding()));
                      return null;
                    }));
        var changed = request.deepCopy();
        changed.withObject("/nativeConnect").put("codeChallenge", Secrets.random());
        assertThrows(
            AurigaException.class,
            () ->
                f.call(
                    () ->
                        f.flow.create(
                            changed,
                            "portal",
                            "https://portal.example.com",
                            "127.0.0.1",
                            null,
                            null)));
      }
      String raw = created.challenge().path("nativeDevice").path("deviceCode").asString();
      assertFalse(raw.isEmpty());
      assertFalse(
          f.call(
                  () ->
                      f.flow.status(
                          created.challenge().path("id").asString(),
                          created.binding(),
                          "portal",
                          "https://portal.example.com"))
              .has("nativeDevice"));
      f.run();
      var done = f.complete(created);
      assertNotNull(done.session());
      assertEquals("complete", done.transaction().path("step").path("type").asString());
      assertFalse(done.session().session().path("mfa").asBoolean());
      assertTrue(f.call(() -> store.tx(() -> store.all("team_totp").isEmpty())));
      verify(f.hooks, never()).verifyMfa(any(), any());
      assertEquals("completed", done.transaction().path("status").asString());
      f.call(
          () ->
              store.tx(
                  () -> {
                    var grant = store.get("oauth_grant", Secrets.hash(raw), false);
                    assertEquals("approved", grant.path("status").asString());
                    for (String field : List.of("providerId", "sourceSessionId", "authGeneration"))
                      assertEquals(
                          done.session().session().path("uacSessionBinding").path(field).asString(),
                          grant.path("uacSessionBinding").path(field).asString());
                    return null;
                  }));
      f.call(
          () -> {
            var issued =
                oauth.token(
                    Map.of(
                        "client_id",
                        "inline-test",
                        "grant_type",
                        OAuthProvider.DEVICE,
                        "device_code",
                        raw,
                        "code_verifier",
                        verifier));
            assertFalse(issued.has("error"), issued.toString());
            assertEquals(
                "invalid_grant",
                oauth
                    .token(
                        Map.of(
                            "client_id",
                            "inline-test",
                            "grant_type",
                            OAuthProvider.DEVICE,
                            "device_code",
                            raw,
                            "code_verifier",
                            verifier))
                    .path("error")
                    .asString());
            var first = tokens.verify(issued.path("access_token").asString());
            var identity = oauth.nativeIdentity(issued.path("access_token").asString(), false);
            // Session establishment creates a LongNode; JSONB/JWT round trips decode small
            // integral values as IntNode. Compare the complete serialized binding, not Java width.
            var expected = Json.read(done.session().session().path("uacSessionBinding").toString());
            assertEquals(expected, first.path("uacSessionBinding"));
            assertEquals(expected, identity.path("uacSessionBinding"));
            var renewed =
                oauth.token(
                    Map.of(
                        "client_id",
                        "inline-test",
                        "grant_type",
                        "refresh_token",
                        "refresh_token",
                        issued.path("refresh_token").asString()));
            assertFalse(renewed.has("error"), renewed.toString());
            var second = tokens.verify(renewed.path("access_token").asString());
            assertEquals(first.path("did"), second.path("did"));
            for (String field : List.of("sourceSessionId", "providerId", "authGeneration"))
              assertEquals(expected.path(field), second.path("uacSessionBinding").path(field));
            store.tx(
                () -> {
                  var next =
                      store.get(
                          "oauth_grant",
                          Secrets.hash(renewed.path("refresh_token").asString()),
                          false);
                  assertEquals(expected, next.path("uacSessionBinding"));
                  assertEquals(
                      expected,
                      store
                          .get("device", first.path("did").asString(), false)
                          .path("uacSessionBinding"));
                  return null;
                });
            oauth.revoke(
                Map.of(
                    "client_id", "inline-test", "token", renewed.path("access_token").asString()));
            assertEquals(
                "invalid_grant",
                oauth
                    .token(
                        Map.of(
                            "client_id",
                            "inline-test",
                            "grant_type",
                            "refresh_token",
                            "refresh_token",
                            renewed.path("refresh_token").asString()))
                    .path("error")
                    .asString());
            if (proof) {
              var repeated =
                  f.flow.create(
                      request, "portal", "https://portal.example.com", "127.0.0.1", null, null);
              assertEquals(
                  raw, repeated.challenge().path("nativeDevice").path("deviceCode").asString());
              assertEquals(
                  "invalid_grant",
                  oauth
                      .token(
                          Map.of(
                              "client_id",
                              "inline-test",
                              "grant_type",
                              OAuthProvider.DEVICE,
                              "device_code",
                              raw,
                              "code_verifier",
                              verifier))
                      .path("error")
                      .asString());
              store.tx(
                  () -> {
                    assertEquals(1, store.all("device").size());
                    return null;
                  });
            }
            var failure =
                assertThrows(
                    AurigaException.class,
                    () -> oauth.nativeIdentity(renewed.path("access_token").asString(), false));
            assertEquals("iam.invalid_token", failure.errorCode().code());
            return null;
          });
      assertThrows(
          AurigaException.class,
          () ->
              f.call(
                  () ->
                      f.flow.create(
                          request.deepCopy().put("purpose", "link"),
                          "portal",
                          "https://portal.example.com",
                          "127.0.0.1",
                          null,
                          null)));
    }
  }

  @ParameterizedTest
  @CsvSource({"false,false", "false,true", "true,false", "true,true"})
  void reviewN1ReplacementCancelsUnfinishedLoginAfterBrowserRecordsExpire(
      boolean fromNavigation, boolean toNavigation) throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.call(
          () ->
              store.tx(
                  () -> {
                    var provider = store.get("idp_provider", f.provider, true);
                    provider.withObject("/admission").put("mfa", "always");
                    store.save("idp_provider", provider);
                    return null;
                  }));
      var nav = navigation(f, "true");
      String binding;
      String transaction;
      if (fromNavigation) {
        var issued = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
        binding = issued.path("transactionCookie").asString();
        var prepared = prepare(f, nav, issued, "auto", null, null);
        f.call(() -> nav.verify(prepared, ssoCookies(f)));
        transaction = prepared.navigation().path("transactionId").asString();
      } else {
        var challenge = f.begin();
        binding = challenge.binding();
        f.run();
        transaction = challenge.challenge().path("transactionId").asString();
      }
      var independent = f.begin();
      var otherContexts =
          f.call(
              () ->
                  store.tx(
                      () ->
                          List.of(
                              f.flow.transaction(
                                  f.provider,
                                  "login",
                                  "admin",
                                  "https://admin.example.com",
                                  "",
                                  "",
                                  null,
                                  binding),
                              f.flow.transaction(
                                  f.provider,
                                  "login",
                                  "portal",
                                  "https://other.example.com",
                                  "",
                                  "",
                                  null,
                                  binding))));
      f.time.advance(121);
      f.call(
          () ->
              store.tx(
                  () -> {
                    store.cleanUac(f.time.instant());
                    assertTrue(
                        store
                            .matching("uac_navigation", "bindingHash", Secrets.hash(binding))
                            .isEmpty());
                    assertTrue(
                        store
                            .matching("uac_challenge", "bindingHash", Secrets.hash(binding))
                            .isEmpty());
                    assertEquals(
                        "pending",
                        store.get("login_tx", transaction, false).path("status").asString());
                    return null;
                  }));
      if (toNavigation) {
        var input = navigationInput(f, "portal").put("transactionCookie", binding);
        f.call(() -> nav.issue(input, false));
      } else {
        f.call(
            () ->
                f.flow.create(
                    Json.object("providerId", f.provider),
                    "portal",
                    "https://portal.example.com",
                    "127.0.0.1",
                    binding,
                    null));
      }
      f.call(
          () ->
              store.tx(
                  () -> {
                    var replaced = store.get("login_tx", transaction, false);
                    assertEquals("cancelled", replaced.path("status").asString());
                    assertFalse(replaced.has("uacCredential"));
                    assertFalse(replaced.has("pendingProfile"));
                    assertTrue(replaced.path("replaced").asBoolean());
                    for (var other : otherContexts)
                      assertEquals(
                          "pending",
                          store
                              .get("login_tx", other.path("id").asString(), false)
                              .path("status")
                              .asString());
                    assertEquals(
                        "pending",
                        store
                            .get(
                                "login_tx",
                                independent.challenge().path("transactionId").asString(),
                                false)
                            .path("status")
                            .asString());
                    return null;
                  }));
      assertEquals(
          "iam.login_tx_finished",
          assertThrows(
                  AurigaException.class,
                  () ->
                      f.call(
                          () ->
                              f.login.advance(
                                  transaction,
                                  binding,
                                  Json.object(
                                      "type",
                                      "form",
                                      "formId",
                                      "platform_totp",
                                      "values",
                                      Json.object("otp", "000000")),
                                  false)))
              .errorCode()
              .code());
      assertTrue(
          f.call(() -> store.tx(() -> store.matching("session", "accountId", f.account.toString())))
              .isEmpty());
      var retry = navigationInput(f, "portal").put("transactionCookie", binding);
      assertEquals(
          "iam.login_tx_finished",
          assertThrows(AurigaException.class, () -> f.call(() -> nav.issue(retry, false)))
              .errorCode()
              .code());
      assertEquals(
          "iam.login_tx_finished",
          assertThrows(
                  AurigaException.class,
                  () ->
                      f.call(
                          () ->
                              f.flow.create(
                                  Json.object("providerId", f.provider),
                                  "portal",
                                  "https://portal.example.com",
                                  "127.0.0.1",
                                  binding,
                                  null)))
              .errorCode()
              .code());
    }
  }

  @Test
  void uacCompletionIsRecordedOnTransactionAndReplacementFencesItsLateSession() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.call(
          () ->
              store.tx(
                  () -> {
                    var row = store.get("idp_provider", f.provider, true);
                    row.withObject("/admission").put("mfa", "always");
                    store.save("idp_provider", row);
                    return null;
                  }));
      var challenge = f.begin();
      f.run();
      var completed = f.complete(challenge);
      assertNotNull(completed.session());
      String sid = completed.session().session().path("sessionId").asString();
      f.call(
          () ->
              store.tx(
                  () -> {
                    assertEquals(
                        sid,
                        store
                            .get("login_tx", completed.transaction().path("id").asString(), false)
                            .path("uacIssuedSessionId")
                            .asString());
                    assertEquals(
                        sid,
                        store
                            .get(
                                "uac_challenge", challenge.challenge().path("id").asString(), false)
                            .path("issuedSessionId")
                            .asString());
                    return null;
                  }));
      f.call(
          () ->
              f.flow.create(
                  Json.object("providerId", f.provider),
                  "portal",
                  "https://portal.example.com",
                  "127.0.0.1",
                  challenge.binding(),
                  null));
      assertTrue(f.session(sid).path("revoked").asBoolean());
      assertThrows(AurigaException.class, () -> f.complete(challenge));
      f.run();
      assertEquals(0, f.departments.get());
    }
  }

  @Test
  void everyPollHasBothPhasesAndLoginInformationFailureDoesNotLogRevocation() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.scanState.set("waiting");
      var challenge = f.begin();
      f.run();
      f.time.advance(2);
      f.scanState.set("scanned");
      f.run();
      f.time.advance(2);
      f.scanState.set("success");
      f.run();
      f.departmentStatus.set(503);
      var result = f.complete(challenge);
      String sid = result.session().session().path("sessionId").asString();
      String next = f.session(sid).path("nextRevalidateAt").asString();
      f.run();
      var events = stageEvents(f);
      var polls =
          events.stream().filter(e -> e.path("stage").asString().equals("scan_status")).toList();
      assertEquals(6, polls.size());
      assertEquals(
          3,
          polls.stream()
              .filter(e -> e.path("phase").asString().equals("end"))
              .map(e -> e.path("pollId").asString())
              .distinct()
              .count());
      assertEquals(
          Set.of("waiting", "scanned", "verified"),
          new HashSet<>(
              polls.stream()
                  .filter(e -> e.path("phase").asString().equals("end"))
                  .map(e -> e.path("result").asString())
                  .toList()));
      assertEquals(
          2,
          events.stream().filter(e -> e.path("stage").asString().equals("token_acquire")).count());
      var info =
          events.stream()
              .filter(
                  e ->
                      e.path("stage").asString().equals("department_lookup")
                          && e.path("phase").asString().equals("end"))
              .findFirst()
              .orElseThrow();
      assertEquals("login_info", info.path("purpose").asString());
      assertEquals(503, info.path("httpStatus").asInt());
      assertEquals("WARN", info.path("level").asString());
      assertTrue(
          events.stream().noneMatch(e -> e.path("stage").asString().equals("session_revoke")));
      assertEquals(next, f.session(sid).path("nextRevalidateAt").asString());
      for (var event : events)
        for (String field :
            List.of(
                "timestamp",
                "service",
                "level",
                "stage",
                "phase",
                "result",
                "durationMs",
                "correlationId",
                "eventId",
                "transactionId",
                "pollId",
                "attempt",
                "parentCorrelationId",
                "trace_id",
                "spanId",
                "requestId",
                "tenantId",
                "providerId",
                "configRevision",
                "empNo",
                "chain",
                "tokenHashPrefix",
                "endpoint",
                "httpStatus",
                "udsCode",
                "udsSubCode",
                "udsMessage",
                "truncated")) assertTrue(event.has(field), field);
      String raw = events.toString();
      assertFalse(raw.contains(f.token));
      assertFalse(raw.contains(f.replacement));
      assertFalse(raw.contains("Test department"));
      assertTrue(events.stream().noneMatch(e -> e.has("udsRawSanitized")));
    }
  }

  static List<ObjectNode> stageEvents(Fixture f) {
    return f.call(
        () ->
            store.tx(
                () ->
                    store
                        .networkJdbc()
                        .query(
                            "SELECT data->'event' FROM iam.uac_diagnostics WHERE tenant_id=? AND data->>'kind'='event' ORDER BY id",
                            (rs, i) -> Json.read(rs.getString(1)),
                            f.tenant)));
  }

  static ObjectNode telemetryMetadata(Fixture f) {
    return Json.object(
        "providerId",
        f.provider,
        "correlationId",
        UUID.randomUUID().toString(),
        "transactionId",
        UUID.randomUUID().toString(),
        "configRevision",
        1);
  }

  static UacDiagnosticSettings diagnosticSettings(Fixture f) {
    return new UacDiagnosticSettings(
        store,
        new UacProviderService(store, f.uac.providers, f.uac.adapter, f.sessions, f.audit, f.time),
        f.audit,
        f.time);
  }

  @Test
  void detailedResponsesUseCapturedRevisionAndExpireAndNeverRetainResponseSecrets()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var settings = diagnosticSettings(f);
      var off = f.call(() -> settings.get(f.provider));
      var on =
          f.call(
              () ->
                  settings.put(
                      f.provider, Json.object("enabled", true), UacDiagnosticSettings.etag(off)));
      var telemetry = new UacTelemetry(store, settings, f.audit, f.time);
      var credential = Json.object("empNo", "001Ab", "token", f.token, "clientIP", "");
      var first =
          f.call(
              () -> telemetry.begin(telemetryMetadata(f), "token_verify", "login_sso", credential));
      var result =
          f.call(
              () ->
                  first.call(
                      () ->
                          f.uac.adapter.verify(
                              Json.object("systemCode", "test-system"), credential)));
      var disabled =
          f.call(
              () ->
                  settings.put(
                      f.provider, Json.object("enabled", false), UacDiagnosticSettings.etag(on)));
      f.call(
          () -> {
            first.end("success", result);
            return null;
          });
      assertTrue(stageEvents(f).stream().noneMatch(e -> e.has("udsRawSanitized")));
      var startedOff =
          f.call(
              () -> telemetry.begin(telemetryMetadata(f), "token_verify", "login_sso", credential));
      var again =
          f.call(
              () ->
                  settings.put(
                      f.provider,
                      Json.object("enabled", true, "ttlSeconds", 2),
                      UacDiagnosticSettings.etag(disabled)));
      var second =
          f.call(
              () ->
                  startedOff.call(
                      () ->
                          f.uac.adapter.verify(
                              Json.object("systemCode", "test-system"), credential)));
      f.call(
          () -> {
            startedOff.end("success", second);
            return null;
          });
      assertTrue(stageEvents(f).stream().noneMatch(e -> e.has("udsRawSanitized")));
      var active =
          f.call(
              () -> telemetry.begin(telemetryMetadata(f), "token_verify", "login_sso", credential));
      var third =
          f.call(
              () ->
                  active.call(
                      () ->
                          f.uac.adapter.verify(
                              Json.object("systemCode", "test-system"), credential)));
      f.call(
          () -> {
            active.end("success", third);
            return null;
          });
      var detail = stageEvents(f).stream().filter(e -> e.has("udsRawSanitized")).toList();
      assertEquals(1, detail.size());
      assertEquals("DEBUG", detail.getFirst().path("level").asString());
      assertFalse(detail.toString().contains(f.token));
      assertFalse(detail.toString().contains(f.replacement));
      assertFalse(detail.toString().contains("001AB"));
      var expires =
          f.call(
              () -> telemetry.begin(telemetryMetadata(f), "token_verify", "login_sso", credential));
      var fourth =
          f.call(
              () ->
                  expires.call(
                      () ->
                          f.uac.adapter.verify(
                              Json.object("systemCode", "test-system"), credential)));
      f.time.advance(2);
      f.call(
          () -> {
            expires.end("success", fourth);
            return null;
          });
      assertEquals(1, stageEvents(f).stream().filter(e -> e.has("udsRawSanitized")).count());
      assertFalse(f.call(() -> settings.get(f.provider)).path("enabled").asBoolean());
      assertEquals(
          again.path("revision").asLong(),
          f.call(() -> settings.get(f.provider)).path("revision").asLong());
    }
  }

  @Test
  void diagnosticSqlFailureDoesNotAbortAuthenticationTransactionAndSafeEventsRetryAfterCommit()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      IamStore failing = spy(store);
      doAnswer(
              i -> {
                store.networkJdbc().execute("SELECT 1/0");
                return i.callRealMethod();
              })
          .when(failing)
          .insert(eq("uac_diagnostics"), anyString(), any(ObjectNode.class), any());
      var telemetry = new UacTelemetry(failing, diagnosticSettings(f), f.audit, f.time);
      f.call(
          () ->
              store.tx(
                  () -> {
                    var stage =
                        telemetry.begin(
                            telemetryMetadata(f), "challenge_start", null, Json.object());
                    stage.end("success", Json.object());
                    store.insert(
                        "rate_limit", "diagnostic-failure-proof", Json.object("value", 1), null);
                    return null;
                  }));
      f.call(
          () ->
              store.tx(
                  () -> {
                    assertNotNull(store.get("rate_limit", "diagnostic-failure-proof", false));
                    return null;
                  }));
      doCallRealMethod()
          .when(failing)
          .insert(eq("uac_diagnostics"), anyString(), any(ObjectNode.class), any());
      telemetry.flushQueue();
      assertEquals(2, stageEvents(f).size());
    }
  }

  @Test
  void uacStageAuditRetriesWithStableEventIdThroughTheRealOutboxSerializer() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var publisher =
          new OutboxEventPublisher(
              store.networkJdbc(), "iam", "iam", new EventSchemas(), Json.MAPPER, f.time, null);
      var real = new OutboxAuditLogger(publisher);
      var transientAudit = mock(AuditLogger.class);
      AtomicBoolean fail = new AtomicBoolean(true);
      doAnswer(
              i -> {
                if (fail.getAndSet(false))
                  throw new IllegalStateException("temporary audit outage");
                real.record(i.getArgument(0));
                return null;
              })
          .when(transientAudit)
          .record(any());
      var telemetry = new UacTelemetry(store, diagnosticSettings(f), transientAudit, f.time);
      f.call(
          () -> {
            var span =
                telemetry.begin(
                    telemetryMetadata(f),
                    "token_verify",
                    "revalidate",
                    Json.object("empNo", "001Ab", "token", f.token));
            span.end("success", Json.object("success", true, "token", f.replacement));
            telemetry.flushAudit();
            return null;
          });
      String event =
          stageEvents(f).stream()
              .filter(e -> e.path("phase").asString().equals("end"))
              .findFirst()
              .orElseThrow()
              .path("eventId")
              .asString();
      f.call(
          () ->
              store.tx(
                  () -> {
                    assertEquals(
                        "true",
                        store
                            .networkJdbc()
                            .queryForObject(
                                "SELECT data->>'auditPending' FROM iam.uac_diagnostics WHERE tenant_id=? AND lookup_key=?",
                                String.class,
                                f.tenant,
                                "event:" + event));
                    return null;
                  }));
      var restarted = new UacTelemetry(store, diagnosticSettings(f), real, f.time);
      f.call(
          () -> {
            restarted.flushAudit();
            restarted.flushAudit();
            return null;
          });
      f.call(
          () ->
              store.tx(
                  () -> {
                    var rows =
                        store
                            .networkJdbc()
                            .queryForList(
                                "SELECT envelope FROM iam.outbox_event WHERE tenant_id=? AND event_type='audit.recorded'",
                                String.class,
                                f.tenant);
                    assertEquals(1, rows.size());
                    var data = Json.MAPPER.readTree(rows.getFirst()).path("data");
                    assertEquals(event, data.path("details").path("eventId").asString());
                    assertEquals(
                        UacDiagnosticSanitizer.tokenHashPrefix(f.token),
                        data.path("details").path("tokenHashPrefix").asString());
                    assertEquals("revalidate", data.path("details").path("purpose").asString());
                    assertFalse(rows.toString().contains(f.token));
                    assertFalse(rows.toString().contains(f.replacement));
                    return null;
                  }));
    }
  }

  @Test
  void providerSignalsRespectSixtySecondFaultAndThirtySecondRevocationThresholdsAndRecover()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var ops = mock(auriga.ops.api.OpsSignals.class);
      doAnswer(
              i -> {
                store.requireTransactionReleased();
                return null;
              })
          .when(ops)
          .observe(any(), any(), any(), any(), anyBoolean());
      var signals = new UacSignals(store, ops, f.time);
      f.uac.telemetry.signals = signals;
      f.call(
          () -> {
            var stage =
                f.uac.telemetry.begin(
                    telemetryMetadata(f), "token_verify", "login_sso", Json.object());
            stage.end(
                "failure",
                Json.object("failureClass", "upstream_fault", "faultReason", "transport_error"));
            signals.flush();
            return null;
          });
      f.time.advance(59);
      f.call(
          () -> {
            signals.flush();
            return null;
          });
      verify(ops, never())
          .observe(eq(f.tenant), eq("iam_uac"), eq(f.provider), eq("warning"), eq(true));
      f.time.advance(2);
      f.call(
          () -> {
            signals.flush();
            return null;
          });
      verify(ops).observe(f.tenant, "iam_uac", f.provider, "warning", true);
      f.call(
          () -> {
            var stage =
                f.uac.telemetry.begin(
                    telemetryMetadata(f), "token_verify", "login_sso", Json.object());
            stage.end("success", Json.object());
            signals.flush();
            return null;
          });
      verify(ops, atLeastOnce()).observe(f.tenant, "iam_uac", f.provider, "warning", false);
      reset(ops);
      var session = f.login().session().session();
      f.call(
          () ->
              store.tx(
                  () -> {
                    f.sessions.revokeOne(session, "logout");
                    store.enqueueSessionProjection(
                        session.path("cookieHash").asString(), f.time.instant());
                    store
                        .networkJdbc()
                        .update(
                            "UPDATE iam.session_projection SET created_at=? WHERE tenant_id=?",
                            java.sql.Timestamp.from(f.time.instant()),
                            f.tenant);
                    return null;
                  }));
      f.time.advance(29);
      f.call(
          () -> {
            signals.flush();
            return null;
          });
      verify(ops, never())
          .observe(eq(f.tenant), eq("iam_uac"), eq(f.provider), eq("warning"), eq(true));
      f.time.advance(2);
      f.call(
          () -> {
            signals.flush();
            return null;
          });
      verify(ops).observe(f.tenant, "iam_uac", f.provider, "warning", true);
      f.call(
          () ->
              store.tx(
                  () -> {
                    store
                        .networkJdbc()
                        .update("DELETE FROM iam.session_projection WHERE tenant_id=?", f.tenant);
                    return null;
                  }));
      f.time.advance(2);
      f.call(
          () -> {
            signals.flush();
            return null;
          });
      verify(ops, atLeastOnce()).observe(f.tenant, "iam_uac", f.provider, "warning", false);
    }
  }

  @Test
  void onlineEnvelopeRotationIsBoundedAndHistoricalKeyRemovalFailsUntilAllPathsMigrate()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String sid = f.login().session().session().path("sessionId").asString();
      var nav = navigation(f, "true");
      f.call(() -> nav.issue(navigationInput(f, "portal"), false));
      String nextKey = UacProviderPostgresTest.key();
      var ring =
          Json.object(
              "activeKeyId", "next", "decryptKeyIds", List.of("initial", "next"), "revision", 1);
      var cipher =
          new UacCredentialCipher(
              new ContractSchemas(), ring, Map.of("initial", f.envelopeKey, "next", nextKey));
      var nextOnly =
          new UacCredentialCipher(
              new ContractSchemas(),
              Json.object("activeKeyId", "next", "decryptKeyIds", List.of("next"), "revision", 2),
              Map.of("next", nextKey));
      var guard = new UacKeyRotation(store, nextOnly);
      var rotation = new UacKeyRotation(store, cipher);
      var wrong =
          new UacCredentialCipher(
              new ContractSchemas(),
              Json.object(
                  "activeKeyId", "initial", "decryptKeyIds", List.of("initial"), "revision", 0),
              Map.of("initial", UacProviderPostgresTest.key()));
      assertThrows(
          IllegalStateException.class,
          () ->
              f.call(
                  () -> {
                    new UacKeyRotation(store, wrong).verifyTenantKeys();
                    return null;
                  }));
      assertThrows(
          IllegalStateException.class,
          () ->
              f.call(
                  () -> {
                    guard.verifyTenantKeys();
                    return null;
                  }));
      f.call(
          () -> {
            rotation.verifyTenantKeys();
            return null;
          });
      int changed = 0;
      for (int i = 0; i < 20; i++) {
        int batch = f.call(() -> rotation.rotateBatch(1));
        assertTrue(batch <= 1);
        changed += batch;
        if (batch == 0) break;
      }
      assertTrue(changed >= 3);
      f.call(
          () -> {
            guard.verifyTenantKeys();
            return null;
          });
      f.call(
          () ->
              store.tx(
                  () -> {
                    var session = store.byId("session", sid, false);
                    var credential =
                        store.byId(
                            "uac_credential", session.path("uacCredentialId").asString(), false);
                    assertEquals("next", credential.path("envelope").path("keyId").asString());
                    assertEquals(
                        f.token,
                        Json.read(
                                nextOnly.decrypt(
                                    credential.path("envelope"),
                                    f.tenant,
                                    UUID.fromString(f.provider)))
                            .path("token")
                            .asString());
                    assertEquals(1, credential.path("version").asLong());
                    return null;
                  }));
    }
  }

  @Test
  void diagnosticsRevisionIsIndependentCrossReplicaAndExpiryAndStorageFaultsFailClosed()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var providers =
          new UacProviderService(
              store, f.uac.providers, f.uac.adapter, f.sessions, f.audit, f.time);
      var first = new UacDiagnosticSettings(store, providers, f.audit, f.time);
      var second = new UacDiagnosticSettings(store, providers, f.audit, f.time);
      String before =
          f.call(() -> store.tx(() -> UacProviderService.etag(providers.row(f.provider, false))));
      var off = f.call(() -> first.get(f.provider));
      assertFalse(off.path("enabled").asBoolean());
      assertEquals(-1L, f.call(() -> first.capture(f.provider)));
      assertEquals(
          "common.precondition_failed",
          assertThrows(
                  AurigaException.class,
                  () -> f.call(() -> first.put(f.provider, Json.object("enabled", true), null)))
              .errorCode()
              .code());
      var on =
          f.call(
              () ->
                  first.put(
                      f.provider,
                      Json.object("enabled", true, "ttlSeconds", 3),
                      UacDiagnosticSettings.etag(off)));
      assertEquals(on, f.call(() -> second.get(f.provider)));
      long revision = on.path("revision").asLong();
      assertTrue(f.call(() -> second.permits(f.provider, revision)));
      assertEquals(
          before,
          f.call(() -> store.tx(() -> UacProviderService.etag(providers.row(f.provider, false)))));
      f.time.advance(3);
      assertFalse(f.call(() -> second.get(f.provider)).path("enabled").asBoolean());
      assertFalse(f.call(() -> first.permits(f.provider, revision)));
      var restarted = new UacDiagnosticSettings(store, providers, f.audit, f.time);
      var newOn =
          f.call(
              () ->
                  restarted.put(
                      f.provider, Json.object("enabled", true), UacDiagnosticSettings.etag(on)));
      assertEquals(
          900,
          Duration.between(f.time.instant(), Instant.parse(newOn.path("expiresAt").asString()))
              .toSeconds());
      assertFalse(f.call(() -> first.permits(f.provider, revision)));
      f.call(
          () ->
              second.put(
                  f.provider, Json.object("enabled", false), UacDiagnosticSettings.etag(newOn)));
      assertFalse(f.call(() -> restarted.get(f.provider)).path("enabled").asBoolean());
      TenantContext.run(
          UUID.randomUUID(),
          () -> assertThrows(AurigaException.class, () -> first.get(f.provider)));
      var broken = mock(IamStore.class);
      when(broken.tx(any())).thenThrow(new IllegalStateException("storage unavailable"));
      assertEquals(
          -1, new UacDiagnosticSettings(broken, providers, f.audit, f.time).capture(f.provider));
      verify(f.audit, atLeast(3)).record(argThat(e -> e.action().equals("iam.provider.update")));
    }
  }

  @Test
  void invitationOwnerCommitCanSurviveIamRollbackWithoutSecondRedemptionOrNewAccount()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.call(
          () ->
              store.tx(
                  () -> {
                    store.delete("identity", f.provider + ":001Ab");
                    return null;
                  }));
      AtomicReference<UUID> canonical = new AtomicReference<>();
      when(f.hooks.resolveUacEmployee(any(), any()))
          .thenAnswer(i -> Optional.ofNullable(canonical.get()));
      when(f.hooks.consumeUacInvitation(
              eq("trusted-invite"), eq(UUID.fromString(f.provider)), eq("001Ab"), any()))
          .thenAnswer(
              i -> {
                assertTrue(canonical.compareAndSet(null, i.getArgument(3)));
                return true;
              });
      AtomicBoolean fail = new AtomicBoolean(true);
      when(f.hooks.uacMember(any()))
          .thenAnswer(
              i -> {
                if (fail.getAndSet(false))
                  throw new IllegalStateException("simulated IAM commit boundary failure");
                return Optional.of(new IdentityPolicyHooks.UacMember("Owner member", "external"));
              });
      var c =
          f.call(
              () ->
                  f.flow.create(
                      Json.object("providerId", f.provider, "invitationCode", "trusted-invite"),
                      "portal",
                      "https://portal.example.com",
                      "127.0.0.1",
                      null,
                      null));
      f.run();
      assertThrows(IllegalStateException.class, () -> f.complete(c));
      assertNotNull(canonical.get());
      f.call(
          () ->
              store.tx(
                  () -> {
                    assertNull(store.get("account", canonical.get().toString(), false));
                    assertEquals(
                        "verified",
                        store
                            .get("uac_challenge", c.challenge().path("id").asString(), false)
                            .path("state")
                            .asString());
                    return null;
                  }));
      var result = f.complete(c);
      assertEquals(
          canonical.get().toString(), result.session().session().path("accountId").asString());
      verify(f.hooks, times(1)).consumeUacInvitation(any(), any(), any(), any());
      f.call(
          () ->
              store.tx(
                  () -> {
                    assertEquals(
                        "external",
                        store
                            .get("account", canonical.get().toString(), false)
                            .path("memberType")
                            .asString());
                    return null;
                  }));
    }
  }

  @Test
  void inactiveOwnerCannotLoginAndMissingProvisioningAuthorityFailsClosed() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var c = f.begin();
      f.run();
      when(f.hooks.uacMember(any())).thenReturn(Optional.empty());
      assertEquals(
          "iam.account_disabled",
          assertThrows(AurigaException.class, () -> f.complete(c)).errorCode().code());
      f.call(
          () ->
              store.tx(
                  () -> {
                    store.delete("identity", f.provider + ":001Ab");
                    return null;
                  }));
      assertEquals(
          "iam.admission_denied",
          assertThrows(AurigaException.class, () -> f.complete(c)).errorCode().code());
      f.call(
          () ->
              store.tx(
                  () -> {
                    assertTrue(store.all("session").isEmpty());
                    return null;
                  }));
    }
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void verifiedScanAndSsoShareOneOrdinaryMemberAndKeepNumericLeadingZeros(boolean ssoFirst)
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String employee = "000942", padded = "\u3000" + employee + "\u00a0";
      f.scanEmployee.set(padded);
      f.expectedVerifyAccount.set(employee);
      f.verifyBody.set(
          Json.object(
              "code",
              Json.object("code", "0000"),
              "bo",
              Json.object("code", "0000"),
              "other",
              Json.object("token", f.replacement)));
      var owner = new AtomicReference<UUID>();
      when(f.hooks.provisionVerifiedUacMember(
              eq(UUID.fromString(f.provider)), eq(employee), any(), anyString()))
          .thenAnswer(i -> owner.compareAndSet(null, i.getArgument(2)));
      var cookies =
          Json.object(
              "test_portal_token", List.of(f.token), "test_portal_account", List.of(padded));
      Supplier<LoginManager.Result> sso =
          () -> {
            var nav = navigation(f, "true");
            var issued = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
            var prepared = prepare(f, nav, issued, "auto", null, null);
            var verified = f.call(() -> nav.verify(prepared, cookies));
            assertTrue(verified.path("success").asBoolean());
            var completed =
                f.call(
                    () ->
                        nav.finish(
                            prepared, verified, issued.path("transactionCookie").asString()));
            assertEquals("authenticated", completed.state());
            return completed.result();
          };
      var first = ssoFirst ? sso.get() : f.login();
      assertNotNull(first.session());
      assertNotNull(owner.get());
      assertNotEquals(f.account, owner.get());
      assertEquals(owner.get().toString(), first.session().session().path("accountId").asString());
      var second = ssoFirst ? f.login() : sso.get();
      assertEquals(owner.get().toString(), second.session().session().path("accountId").asString());
      verify(f.hooks, times(1)).provisionVerifiedUacMember(any(), anyString(), any(), anyString());
      verify(f.hooks, never()).consumeUacInvitation(anyString(), any(), anyString(), any());
      f.call(
          () ->
              store.tx(
                  () -> {
                    assertEquals(
                        "member",
                        store
                            .get("account", owner.get().toString(), false)
                            .path("memberType")
                            .asString());
                    assertEquals(
                        owner.get().toString(),
                        store
                            .get("identity", f.provider + ":" + employee, false)
                            .path("accountId")
                            .asString());
                    return null;
                  }));
    }
  }

  @Test
  void existingInactiveEmployeeBindingCannotStartFirstFactorEnrollment() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String employee = "000942";
      f.scanEmployee.set(employee);
      when(f.hooks.knownUacEmployee(UUID.fromString(f.provider), employee))
          .thenReturn(Optional.of(f.account));
      f.call(
          () ->
              store.tx(
                  () -> {
                    var provider = store.get("idp_provider", f.provider, true);
                    provider.withObject("/admission").put("mfa", "always");
                    store.save("idp_provider", provider);
                    return null;
                  }));
      var challenge = f.begin();
      f.run();
      assertEquals(
          "iam.admission_denied",
          assertThrows(AurigaException.class, () -> f.complete(challenge)).errorCode().code());
      verify(f.hooks, never()).provisionVerifiedUacMember(any(), anyString(), any(), anyString());
      f.call(
          () ->
              store.tx(
                  () -> {
                    var tx =
                        store.get(
                            "login_tx",
                            challenge.challenge().path("transactionId").asString(),
                            false);
                    assertNotNull(tx);
                    assertFalse(tx.has("firstTotpSecret"));
                    assertTrue(store.all("session").isEmpty());
                    return null;
                  }));
    }
  }

  @ParameterizedTest
  @ValueSource(strings = {"never", "new_device", "always"})
  void firstVerifiedPortalScanCompletesWithoutPlatformAuthenticator(String policy)
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.call(
          () ->
              store.tx(
                  () -> {
                    var provider = store.get("idp_provider", f.provider, true);
                    provider.withObject("/admission").put("mfa", policy);
                    store.save("idp_provider", provider);
                    return null;
                  }));
      f.scanEmployee.set("009Xy");
      f.expectedVerifyAccount.set("009Xy");
      f.verifyBody.set(
          Json.object(
              "code",
              Json.object("code", "0000"),
              "bo",
              Json.object("code", "0000"),
              "other",
              Json.object("token", f.replacement)));
      when(f.hooks.provisionVerifiedUacMember(
              eq(UUID.fromString(f.provider)), eq("009Xy"), any(), anyString()))
          .thenReturn(true);
      var challenge = f.begin();
      f.run();
      var completed = f.complete(challenge);
      assertNotNull(completed.session());
      assertEquals("completed", completed.transaction().path("status").asString());
      assertEquals("complete", completed.transaction().path("step").path("type").asString());
      assertFalse(completed.session().session().path("mfa").asBoolean());
      assertTrue(f.call(() -> store.tx(() -> store.all("team_totp").isEmpty())));
      verify(f.hooks, times(1)).provisionVerifiedUacMember(any(), anyString(), any(), anyString());
      verify(f.hooks, never()).verifyMfa(any(), any());
    }
  }

  @ParameterizedTest
  @ValueSource(strings = {"never", "new_device", "always"})
  void verifiedSsoCompletesWithoutPlatformAuthenticator(String policy) throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.call(
          () ->
              store.tx(
                  () -> {
                    var provider = store.get("idp_provider", f.provider, true);
                    provider.withObject("/admission").put("mfa", policy);
                    store.save("idp_provider", provider);
                    return null;
                  }));
      var nav = navigation(f, "true");
      var issued = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
      var prepared = prepare(f, nav, issued, "auto", null, null);
      var verified = f.call(() -> nav.verify(prepared, ssoCookies(f)));
      var completed =
          f.call(() -> nav.finish(prepared, verified, issued.path("transactionCookie").asString()));
      assertEquals("authenticated", completed.state());
      assertNotNull(completed.result().session());
      assertEquals(
          "complete", completed.result().transaction().path("step").path("type").asString());
      assertFalse(completed.result().session().session().path("mfa").asBoolean());
      assertTrue(f.call(() -> store.tx(() -> store.all("team_totp").isEmpty())));
      verify(f.hooks, never()).verifyMfa(any(), any());
    }
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void verifiedQrOrSsoCannotCompleteAfterProviderRevisionChanges(boolean sso) throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.call(
          () ->
              store.tx(
                  () -> {
                    store.delete("identity", f.provider + ":001Ab");
                    store.delete("account", f.account.toString());
                    var row = store.get("idp_provider", f.provider, true);
                    row.withObject("/admission").put("mfa", "always");
                    store.save("idp_provider", row);
                    return null;
                  }));
      when(f.hooks.provisionVerifiedUacMember(any(), anyString(), any(), anyString()))
          .thenReturn(true);
      java.util.function.Supplier<LoginManager.Result> complete;
      if (sso) {
        var nav = navigation(f, "true");
        var issued = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
        var binding = issued.path("transactionCookie").asString();
        var prepared = prepare(f, nav, issued, "auto", null, null);
        var verified = f.call(() -> nav.verify(prepared, ssoCookies(f)));
        complete = () -> f.call(() -> nav.finish(prepared, verified, binding)).result();
      } else {
        var challenge = f.begin();
        f.run();
        complete = () -> f.complete(challenge);
      }
      var config =
          new UacProviderService(
              store, f.uac.providers, f.uac.adapter, f.sessions, f.audit, f.time);
      f.call(
          () -> {
            var etag = store.tx(() -> UacProviderService.etag(config.row(f.provider, false)));
            return config.put(
                f.provider,
                Json.object("enabled", true, "baseUrl", f.origin, "systemCode", "replacement"),
                etag);
          });
      if (sso) {
        var rejected = complete.get();
        assertNull(rejected.session());
        assertEquals("failed", rejected.transaction().path("status").asString());
      } else {
        assertThrows(AurigaException.class, complete::get);
      }
      verify(f.hooks, never()).provisionVerifiedUacMember(any(), anyString(), any(), anyString());
      f.call(
          () ->
              store.tx(
                  () -> {
                    for (String table : List.of("account", "identity", "team_totp", "session"))
                      assertTrue(store.all(table).isEmpty(), table);
                    return null;
                  }));
    }
  }

  @Test
  void aCaseVariantCannotEnrollAroundAnExistingBindingAndAnInvalidInviteDoesNotAutoJoin()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.scanEmployee.set("001AB");
      f.expectedVerifyAccount.set("001AB");
      var caseVariant = f.begin();
      f.run();
      assertEquals(
          "iam.admission_denied",
          assertThrows(AurigaException.class, () -> f.complete(caseVariant)).errorCode().code());
      f.scanEmployee.set("009Xy");
      f.expectedVerifyAccount.set("009Xy");
      f.verifyBody.set(
          Json.object(
              "code",
              Json.object("code", "0000"),
              "bo",
              Json.object("code", "0000"),
              "other",
              Json.object("token", f.replacement)));
      var deniedInvite =
          f.call(
              () ->
                  f.flow.create(
                      Json.object("providerId", f.provider, "invitationCode", "invalid-invite"),
                      "portal",
                      "https://portal.example.com",
                      "127.0.0.1",
                      null,
                      null));
      f.run();
      assertEquals(
          "iam.admission_denied",
          assertThrows(AurigaException.class, () -> f.complete(deniedInvite)).errorCode().code());
      verify(f.hooks, never()).provisionVerifiedUacMember(any(), anyString(), any(), anyString());
      verify(f.hooks)
          .consumeUacInvitation(
              eq("invalid-invite"), eq(UUID.fromString(f.provider)), eq("009Xy"), any());
    }
  }

  @Test
  void linkCompletionRechecksSourceGenerationWithoutFreshnessRequirement() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var source = f.login().session().session();
      var c =
          f.call(
              () ->
                  f.flow.create(
                      Json.object("providerId", f.provider, "purpose", "link"),
                      "portal",
                      "https://portal.example.com",
                      "127.0.0.1",
                      null,
                      source));
      f.run();
      f.call(
          () ->
              store.tx(
                  () -> {
                    var row = store.byId("session", source.path("id").asString(), true);
                    row.put("authGeneration", row.path("authGeneration").asLong() + 1);
                    row.withObject("/uacSessionBinding")
                        .put("authGeneration", row.path("authGeneration").asLong());
                    store.save("session", row);
                    return null;
                  }));
      assertEquals(
          "iam.unauthenticated",
          assertThrows(AurigaException.class, () -> f.complete(c)).errorCode().code());
      var stale = source.deepCopy().put("authTime", f.time.instant().minusSeconds(601).toString());
      var staleLink =
          f.call(
              () ->
                  f.flow.create(
                      Json.object("providerId", f.provider, "purpose", "link"),
                      "portal",
                      "https://portal.example.com",
                      "127.0.0.1",
                      null,
                      stale));
      assertFalse(staleLink.challenge().path("id").asString().isEmpty());
    }
  }

  @Test
  void concurrentCompleteCreatesOneSessionAndOneInformationJobAndResponseCanBeRecovered()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var challenge = f.begin();
      String id = challenge.challenge().path("id").asString();
      for (int i = 0; i < 5; i++)
        f.call(
            () -> f.flow.status(id, challenge.binding(), "portal", "https://portal.example.com"));
      assertEquals(0, f.scans.get());
      f.run();
      assertEquals(1, f.scans.get());
      try (var pool = Executors.newFixedThreadPool(2)) {
        var first = pool.submit(() -> f.complete(challenge));
        var second = pool.submit(() -> f.complete(challenge));
        var a = first.get(20, TimeUnit.SECONDS);
        var b = second.get(20, TimeUnit.SECONDS);
        assertEquals(a.session().cookie(), b.session().cookie());
        assertEquals(
            a.session().session().path("sessionId"), b.session().session().path("sessionId"));
        String sid = a.session().session().path("sessionId").asString();
        String next = f.session(sid).path("nextRevalidateAt").asString();
        assertEquals(0, f.departments.get());
        f.run();
        f.run();
        assertEquals(1, f.departments.get());
        assertEquals("available", f.session(sid).path("uacLoginInfo").path("status").asString());
        assertEquals(next, f.session(sid).path("nextRevalidateAt").asString());
        assertEquals(0, f.verifications.get());
        f.call(
            () ->
                store.tx(
                    () -> {
                      assertEquals(1, store.all("session").size());
                      return null;
                    }));
      }
    }
  }

  @Test
  void verifiedDepartmentProjectsOnceAndRetriesIndependentlyOfLogin() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var login = f.login();
      String sid = login.session().session().path("sessionId").asString();
      f.run();
      UUID provider = UUID.fromString(f.provider);
      f.worker.hooks(() -> f.hooks);
      doThrow(new IllegalStateException())
          .doNothing()
          .when(f.hooks)
          .uacDepartment(provider, f.account, "001Ab", 1L, "Test department");
      f.run();
      assertFalse(f.session(sid).has("departmentProjected"));
      f.departmentStatus.set(500);
      f.login();
      f.run();
      assertFalse(f.session(sid).has("departmentProjected"));
      f.time.advance(31);
      f.run();
      f.run();
      verify(f.hooks, times(2)).uacDepartment(provider, f.account, "001Ab", 1L, "Test department");
      assertTrue(f.session(sid).path("departmentProjected").asBoolean());
      assertEquals(2, f.departments.get());
      verify(f.hooks, times(2)).uacDepartment(any(), any(), any(), anyLong(), any());
    }
  }

  @Test
  void departmentBackfillSkipsSupersededSuccesses() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.login();
      f.run();
      f.login();
      f.run();
      f.worker.hooks(() -> f.hooks);
      f.run();
      verify(f.hooks)
          .uacDepartment(UUID.fromString(f.provider), f.account, "001Ab", 2L, "Test department");
      verify(f.hooks, times(1)).uacDepartment(any(), any(), any(), anyLong(), any());
      assertEquals(2, f.departments.get());
    }
  }

  @Test
  void informationFailureNeverRevokesOrChangesDeadlineAndIsNotRetriedAfterRestart()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.departmentStatus.set(500);
      var login = f.login();
      String sid = login.session().session().path("sessionId").asString();
      String next = f.session(sid).path("nextRevalidateAt").asString();
      f.run();
      var restarted = new UacWorker(f.uac, f.audit);
      try {
        f.call(restarted::runOnce);
      } finally {
        restarted.destroy();
      }
      assertEquals(1, f.departments.get());
      assertEquals("unavailable", f.session(sid).path("uacLoginInfo").path("status").asString());
      assertEquals(next, f.session(sid).path("nextRevalidateAt").asString());
      assertFalse(f.session(sid).path("revoked").asBoolean());
    }
  }

  @Test
  void interruptedInformationLeaseIsNotRepeatedAndLeavesWarningEvidence() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String sid = f.login().session().session().path("sessionId").asString();
      f.call(
          () ->
              store.tx(
                  () -> {
                    for (ObjectNode job : store.all("uac_job")) {
                      if (!"info".equals(job.path("kind").asString())) continue;
                      job.put("started", true);
                      job.put("leaseUntil", f.time.instant().minusSeconds(1).toString());
                      job.put("leaseToken", UUID.randomUUID().toString());
                      store.save("uac_job", job);
                    }
                    return null;
                  }));
      f.run();
      f.run();
      assertEquals(0, f.departments.get());
      assertEquals("unavailable", f.session(sid).path("uacLoginInfo").path("status").asString());
      assertFalse(f.session(sid).path("revoked").asBoolean());
      assertTrue(
          stageEvents(f).stream()
              .anyMatch(
                  e ->
                      "department_lookup".equals(e.path("stage").asString())
                          && "end".equals(e.path("phase").asString())
                          && "WARN".equals(e.path("level").asString())
                          && "interrupted".equals(e.path("faultReason").asString())));
    }
  }

  @Test
  void dueVerificationRotatesOnlyAtDeadlineAndPersistsNextPeriod() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String sid = f.login().session().session().path("sessionId").asString();
      f.run();
      f.time.advance(7199);
      f.run();
      assertEquals(0, f.verifications.get());
      f.time.advance(32);
      f.run();
      assertEquals(1, f.verifications.get());
      assertEquals(f.replacement, f.read(sid).path("token").asString());
      var round =
          stageEvents(f).stream()
              .filter(
                  e ->
                      "session_revalidate".equals(e.path("stage").asString())
                          && "end".equals(e.path("phase").asString()))
              .findFirst()
              .orElseThrow();
      assertEquals("token-verify", round.path("strategy").asString());
      assertEquals(1, round.path("attempt").asInt());
      assertEquals(3, round.path("maxRetries").asInt());
      assertEquals(1, round.path("credentialVersion").asInt());
      assertEquals(7200, round.path("intervalSeconds").asInt());
      assertEquals(31000, round.path("dueLagMs").asLong());
      assertEquals(
          UacDiagnosticSanitizer.tokenHashPrefix(f.token),
          round.path("oldTokenHashPrefix").asString());
      assertEquals(
          UacDiagnosticSanitizer.tokenHashPrefix(f.replacement),
          round.path("newTokenHashPrefix").asString());
      assertTrue(round.path("tokenReplaced").asBoolean());
      assertTrue(round.path("identityMatched").asBoolean());
      assertEquals("strip-ascii-fold-v1", round.path("identityComparisonVersion").asString());
      assertFalse(round.path("retry_pending").asBoolean(true));
      assertEquals(
          f.time.instant().plusSeconds(7200).toString(),
          f.session(sid).path("nextRevalidateAt").asString());
      assertEquals(1, f.departments.get());
      f.run();
      assertEquals(1, f.verifications.get());
    }
  }

  @Test
  void rolledBackRevocationNeverReportsCommitted() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String sid = f.login().session().session().path("sessionId").asString();
      assertThrows(
          IllegalStateException.class,
          () ->
              f.call(
                  () ->
                      store.tx(
                          () -> {
                            f.sessions.revokeOne(store.byId("session", sid, true), "security");
                            throw new IllegalStateException("synthetic rollback");
                          })));
      f.call(
          () -> {
            f.uac.telemetry.flushQueue();
            return null;
          });
      var events =
          stageEvents(f).stream()
              .filter(e -> "session_revoke".equals(e.path("stage").asString()))
              .toList();
      assertTrue(
          events.stream().anyMatch(e -> "requested".equals(e.path("revocationPhase").asString())));
      assertTrue(
          events.stream()
              .anyMatch(e -> "rolled_back".equals(e.path("revocationPhase").asString())));
      assertFalse(
          events.stream().anyMatch(e -> "committed".equals(e.path("revocationPhase").asString())));
    }
  }

  @Test
  void expiredRevalidationCommitsThroughRealOutboxAndDoesNotBlockNewScans() throws Exception {
    try (var f = new Fixture("token-verify", 1)) {
      var publisher =
          new OutboxEventPublisher(
              store.networkJdbc(), "iam", "iam", new EventSchemas(), Json.MAPPER, f.time, null);
      doAnswer(i -> publisher.publish(i.getArgument(0), i.getArgument(1), i.getArgument(2)))
          .when(f.events)
          .publish(eq("identity.session_revoked"), anyString(), any());
      String sid = f.login().session().session().path("sessionId").asString();
      f.run();
      f.verifyStatus.set(503);
      f.time.advance(7231);
      f.run();
      assertFalse(f.session(sid).path("revoked").asBoolean());

      // Skip the retry window so runOnce hits the expiration sweep before claiming the QR job.
      f.time.advance(10);
      f.verifyStatus.set(200);
      var next = f.begin();
      int scans = f.scans.get();
      f.run();
      assertEquals(scans + 1, f.scans.get());
      assertTrue(f.session(sid).path("revoked").asBoolean());
      assertNotEquals(sid, f.complete(next).session().session().path("sessionId").asString());
      assertEquals(
          List.of("expired"),
          f.call(
              () ->
                  store.tx(
                      () ->
                          store
                              .networkJdbc()
                              .queryForList(
                                  "SELECT envelope::jsonb->'data'->>'reason' FROM iam.outbox_event WHERE tenant_id=? AND event_type='identity.session_revoked'",
                                  String.class,
                                  f.tenant))));
      assertTrue(
          stageEvents(f).stream()
              .anyMatch(
                  e ->
                      "session_revoke".equals(e.path("stage").asString())
                          && "committed".equals(e.path("revocationPhase").asString())
                          && "revalidation_unreachable".equals(e.path("faultReason").asString())));
    }
  }

  @Test
  void upstreamFaultUsesPersistedBudgetAndNeverAdvancesDeadline() throws Exception {
    try (var f = new Fixture("token-verify", 1)) {
      String sid = f.login().session().session().path("sessionId").asString();
      f.run();
      String next = f.session(sid).path("nextRevalidateAt").asString();
      f.verifyStatus.set(503);
      f.time.advance(7231);
      f.run();
      assertEquals(1, f.verifications.get());
      assertFalse(f.session(sid).path("revoked").asBoolean());
      assertEquals(next, f.session(sid).path("nextRevalidateAt").asString());
      f.run();
      assertEquals(1, f.verifications.get());
      assertTrue(
          stageEvents(f).stream()
              .anyMatch(
                  e ->
                      "session_revalidate".equals(e.path("stage").asString())
                          && "end".equals(e.path("phase").asString())
                          && e.path("retry_pending").asBoolean()
                          && e.path("retryAt").isString()
                          && e.path("retryDeadline").isString()));
      f.time.advance(5);
      f.run();
      assertEquals(2, f.verifications.get());
      assertTrue(f.session(sid).path("revoked").asBoolean());
      assertTrue(
          stageEvents(f).stream()
              .anyMatch(
                  e ->
                      "session_revalidate".equals(e.path("stage").asString())
                          && "end".equals(e.path("phase").asString())
                          && e.path("retry_exhausted").asBoolean()));
      assertTrue(
          stageEvents(f).stream()
              .anyMatch(
                  e ->
                      "session_revoke".equals(e.path("stage").asString())
                          && "committed".equals(e.path("revocationPhase").asString())
                          && e.path("authGeneration").asLong() > 0));
      assertEquals(
          "common.unauthenticated",
          assertThrows(AurigaException.class, () -> f.read(sid)).errorCode().code());
    }
  }

  @Test
  void futureSessionSharingCredentialIsNotRevalidatedOrRevokedBeforeItsOwnDeadline()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String first = f.login().session().session().path("sessionId").asString();
      f.run();
      f.time.advance(3600);
      String second = f.login().session().session().path("sessionId").asString();
      f.run();
      assertEquals(
          f.session(first).path("uacCredentialId"), f.session(second).path("uacCredentialId"));
      f.verifyBody.set(
          Json.object("code", Json.object("code", "rejected"), "bo", Json.object("code", "0000")));
      f.time.advance(3631);
      f.run();
      assertTrue(f.session(first).path("revoked").asBoolean());
      assertFalse(f.session(second).path("revoked").asBoolean());
      assertEquals(f.token, f.read(second).path("token").asString());
      assertEquals(1, f.verifications.get());
      f.time.advance(3631);
      f.run();
      assertTrue(f.session(second).path("revoked").asBoolean());
      assertEquals(2, f.verifications.get());
    }
  }

  @Test
  void departmentStrategyFailsOnceWhileInformationLookupRemainsInformational() throws Exception {
    try (var f = new Fixture("department", 3)) {
      String sid = f.login().session().session().path("sessionId").asString();
      f.run();
      f.departmentStatus.set(500);
      f.time.advance(7231);
      f.run();
      assertEquals(2, f.departments.get());
      assertEquals(0, f.verifications.get());
      assertTrue(f.session(sid).path("revoked").asBoolean());
      f.run();
      assertEquals(2, f.departments.get());
    }
  }

  static UacNavigation navigation(Fixture f, String enabled) {
    return new UacNavigation(
        store,
        f.flow,
        f.uac,
        new UacProviderService(store, f.uac.providers, f.uac.adapter, f.sessions, f.audit, f.time),
        f.login,
        f.time,
        enabled);
  }

  static ObjectNode navigationInput(Fixture f, String continuation) {
    return Json.object(
        "requestId",
        UUID.randomUUID().toString(),
        "providerId",
        f.provider,
        "origin",
        "https://portal.example.com",
        "continuation",
        continuation,
        "fetchMetadata",
        Json.object("dest", "document", "mode", "navigate", "site", "none", "user", "?1"));
  }

  static ObjectNode ssoInput(Fixture f, ObjectNode issued, String mode) {
    return Json.object(
        "providerId",
        f.provider,
        "navigationProof",
        issued.path("context").path("navigationProof"),
        "mode",
        mode);
  }

  static UacNavigation.Prepared prepare(
      Fixture f,
      UacNavigation nav,
      ObjectNode issued,
      String mode,
      String suppression,
      String session) {
    return f.call(
        () ->
            nav.prepare(
                ssoInput(f, issued, mode),
                issued.path("transactionCookie").asString(),
                issued.path("csrfCookie").asString(),
                issued.path("csrfCookie").asString(),
                suppression,
                session,
                "https://portal.example.com"));
  }

  static ObjectNode ssoCookies(Fixture f) {
    return Json.object(
        "test_portal_token", List.of(f.token), "test_portal_account", List.of("001Ab"));
  }

  @Test
  void portalSsoSavesVerifiedNewTokenAndSharesTheInformationJobWithoutQr() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var nav = navigation(f, "true");
      ObjectNode input = navigationInput(f, "portal");
      var issued = f.call(() -> nav.issue(input, false));
      assertEquals(issued, f.call(() -> nav.issue(input, false)));
      assertTrue(issued.path("context").path("autoEligible").asBoolean());
      assertFalse(issued.path("context").path("autoSuppressed").asBoolean());
      assertTrue(SessionManager.canonicalCsrf(issued.path("csrfCookie").asString()));
      var prepared = prepare(f, nav, issued, "auto", null, null);
      JsonNode verified = f.call(() -> nav.verify(prepared, ssoCookies(f)));
      var completed =
          f.call(() -> nav.finish(prepared, verified, issued.path("transactionCookie").asString()));
      assertEquals("authenticated", completed.state());
      assertEquals(0, f.scans.get());
      assertEquals(1, f.verifications.get());
      String sid = completed.result().session().session().path("sessionId").asString();
      assertEquals(f.replacement, f.read(sid).path("token").asString());
      assertEquals(0, f.departments.get());
      f.run();
      f.run();
      assertEquals(1, f.departments.get());
      assertEquals(
          issued.path("context").path("transactionId").asString(),
          completed.result().transaction().path("id").asString());
      assertEquals(
          completed.correlation(),
          f.call(
              () ->
                  nav.correlation(
                      ssoInput(f, issued, "auto"),
                      issued.path("transactionCookie").asString(),
                      "https://portal.example.com")));
      assertEquals(
          "common.conflict",
          assertThrows(AurigaException.class, () -> prepare(f, nav, issued, "auto", null, null))
              .errorCode()
              .code());
    }
  }

  @Test
  void replacementFencesLateSsoAndCompletedQrAndOnlyOneSuccessorWins() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var nav = navigation(f, "true");
      var issued = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
      var prepared = prepare(f, nav, issued, "auto", null, null);
      var verified = f.call(() -> nav.verify(prepared, ssoCookies(f)));
      var qr =
          f.call(
              () ->
                  f.flow.create(
                      Json.object("providerId", f.provider),
                      "portal",
                      "https://portal.example.com",
                      "127.0.0.1",
                      issued.path("transactionCookie").asString(),
                      null));
      assertEquals(
          "common.conflict",
          assertThrows(
                  AurigaException.class,
                  () ->
                      f.call(
                          () ->
                              nav.finish(
                                  prepared, verified, issued.path("transactionCookie").asString())))
              .errorCode()
              .code());
      f.run();
      var completed = f.complete(qr);
      String sid = completed.session().session().path("sessionId").asString();
      var next = navigationInput(f, "portal");
      next.put("transactionCookie", qr.binding());
      f.call(() -> nav.issue(next, false));
      assertTrue(f.session(sid).path("revoked").asBoolean());
      assertThrows(AurigaException.class, () -> f.complete(qr));
      assertThrows(
          AurigaException.class,
          () ->
              f.call(
                  () ->
                      nav.issue(
                          next.deepCopy().put("requestId", UUID.randomUUID().toString()), false)));
      assertEquals(1, f.verifications.get());
    }
  }

  @Test
  void navigationKeepsAcknowledgedSsoSessionButRevokesUnacknowledgedResponse() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var nav = navigation(f, "true");
      var issued = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
      var prepared = prepare(f, nav, issued, "auto", null, null);
      var verified = f.call(() -> nav.verify(prepared, ssoCookies(f)));
      var completed =
          f.call(() -> nav.finish(prepared, verified, issued.path("transactionCookie").asString()));
      String sid = completed.result().session().session().path("sessionId").asString();
      var next = navigationInput(f, "portal");
      next.put("transactionCookie", issued.path("transactionCookie").asString());
      next.put("csrfCookie", completed.result().session().csrf());
      var acknowledged = f.call(() -> nav.issue(next, false));
      assertFalse(f.session(sid).path("revoked").asBoolean());
      assertEquals(completed.result().session().csrf(), acknowledged.path("csrfCookie").asString());
      var other = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
      var p = prepare(f, nav, other, "auto", null, null);
      var result =
          f.call(
              () ->
                  nav.finish(
                      p, nav.verify(p, ssoCookies(f)), other.path("transactionCookie").asString()));
      var retry = navigationInput(f, "portal");
      retry.put("transactionCookie", other.path("transactionCookie").asString());
      f.call(() -> nav.issue(retry, false));
      assertTrue(
          f.session(result.result().session().session().path("sessionId").asString())
              .path("revoked")
              .asBoolean());
    }
  }

  @Test
  void reviewF1NavigationPreservesPortalCsrfWithoutTransactionCookie() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var logged = f.login();
      var input = navigationInput(f, "portal").put("csrfCookie", logged.session().csrf());
      var issued = f.call(() -> navigation(f, "true").issue(input, false));
      assertEquals(logged.session().csrf(), issued.path("csrfCookie").asString());
      var access = HttpBoundaryTest.fixture("domain-proxy.json");
      var request = HttpBoundaryTest.request(access, "portal");
      var identity =
          spy(
              new RequestIdentity(
                  access, new RequestIdentity.Hop(Set.of("127.0.0.1"), null, true)));
      doReturn(new RequestIdentity.Host(f.tenant, "portal", true)).when(identity).host(request);
      request.addHeader("Origin", access.portalUrl());
      request.addHeader("X-Auriga-CSRF", issued.path("csrfCookie").asString());
      request.setCookies(
          new jakarta.servlet.http.Cookie(
              identity.cookieName(request, "auriga_csrf"), issued.path("csrfCookie").asString()),
          new jakarta.servlet.http.Cookie(
              identity.cookieName(request, "auriga_session"), logged.session().cookie()));
      String sid = logged.session().session().path("sessionId").asString();
      RequestContext.start(null, null)
          .withPrincipal(f.principal(sid))
          .run(
              () ->
                  f.call(
                      () ->
                          store.tx(
                              () -> {
                                var source = identity.browserSession(request, f.sessions, true);
                                f.sessions.revokeOne(source, "logout");
                                return null;
                              })));
      assertTrue(f.session(sid).path("revoked").asBoolean());
    }
  }

  @Test
  void reviewF1NavigationPreservesAcknowledgedQrSession() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var challenge = f.begin();
      f.run();
      var logged = f.complete(challenge);
      var input =
          navigationInput(f, "portal")
              .put("csrfCookie", logged.session().csrf())
              .put("transactionCookie", challenge.binding());
      var issued = f.call(() -> navigation(f, "true").issue(input, false));
      assertFalse(
          f.session(logged.session().session().path("sessionId").asString())
              .path("revoked")
              .asBoolean());
      assertEquals(logged.session().csrf(), issued.path("csrfCookie").asString());
    }
  }

  @Test
  void reviewF2DeviceCredentialsCarryAuthoritativeBindingAndCurrentVersion() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var logged = f.login();
      String sid = logged.session().session().path("sessionId").asString();
      String deviceId = UUID.randomUUID().toString();
      f.call(
          () ->
              store.tx(
                  () ->
                      store.insert(
                          "device",
                          deviceId,
                          Json.object(
                              "accountId",
                              f.account.toString(),
                              "sessionId",
                              sid,
                              "scope",
                              "auriga.connect",
                              "revoked",
                              false,
                              "uacSessionBinding",
                              f.session(sid).path("uacSessionBinding")),
                          null)));
      var principal =
          new AurigaPrincipal(
              f.account.toString(),
              f.tenant,
              PrincipalType.DEVICE,
              TokenContext.DEVICE,
              null,
              deviceId,
              "member",
              List.of(),
              Set.of(),
              f.time.instant(),
              null,
              UUID.randomUUID().toString());
      var before = f.call(() -> store.tx(() -> f.uac.credentials(principal)));
      assertTrue(before.has("binding"));
      assertTrue(before.has("credentialVersion"));
      new ContractSchemas()
          .validate(
              "plugin/shell-auth-control.schema.json#/$defs/ShellAuthHostCredentials", before);
      assertEquals(deviceId, before.path("binding").path("deviceId").asString());
      assertEquals(f.tenant.toString(), before.path("binding").path("tenantId").asString());
      assertEquals(f.account.toString(), before.path("binding").path("memberId").asString());
      assertEquals(sid, before.path("binding").path("sourceSessionId").asString());
      f.time.advance(7231);
      f.run();
      var after = f.call(() -> store.tx(() -> f.uac.credentials(principal)));
      assertTrue(
          after.path("credentialVersion").asLong() > before.path("credentialVersion").asLong());
      assertEquals(f.replacement, after.path("token").asString());
      assertEquals(
          before.path("binding").path("authGeneration"),
          after.path("binding").path("authGeneration"));
    }
  }

  @Test
  void rejectedPortalCookieDoesNotTryAnotherAccountOrRestoreOldToken() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.verifyBody.set(
          Json.object("code", Json.object("code", "0000"), "bo", Json.object("code", "denied")));
      var nav = navigation(f, "true");
      var issued = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
      var p = prepare(f, nav, issued, "auto", null, null);
      var cookies = ssoCookies(f);
      cookies.set("test_uds_token", Json.MAPPER.valueToTree(List.of(Secrets.random())));
      cookies.set("test_uds_account", Json.MAPPER.valueToTree(List.of("AnotherUser")));
      var verified = f.call(() -> nav.verify(p, cookies));
      assertFalse(verified.path("success").asBoolean());
      assertEquals(
          "scan_required",
          f.call(() -> nav.finish(p, verified, issued.path("transactionCookie").asString()))
              .state());
      assertEquals(1, f.verifications.get());
      assertEquals(0, f.departments.get());
      f.call(
          () ->
              store.tx(
                  () -> {
                    assertTrue(store.all("session").isEmpty());
                    return null;
                  }));
    }
  }

  @Test
  void reviewL1SsoUsesVerifiedEmployeeAndSharesQrIdentity() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      ((ObjectNode) f.verifyBody.get()).withObject("/bo").put("user", " 001AB ");
      when(f.hooks.resolveUacEmployee(UUID.fromString(f.provider), "001AB"))
          .thenReturn(Optional.of(f.account));
      var nav = navigation(f, "true");
      var issued = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
      var prepared = prepare(f, nav, issued, "auto", null, null);
      var result =
          f.call(
              () ->
                  nav.finish(
                      prepared,
                      nav.verify(prepared, ssoCookies(f)),
                      issued.path("transactionCookie").asString()));
      String sid = result.result().session().session().path("sessionId").asString();
      assertEquals("001AB", f.read(sid).path("empNo").asString());
      assertEquals(
          f.account.toString(), result.result().session().session().path("accountId").asString());
      f.scanEmployee.set(" 001AB ");
      var qr = f.login();
      assertEquals(f.account.toString(), qr.session().session().path("accountId").asString());
      assertEquals(
          "001AB",
          f.read(qr.session().session().path("sessionId").asString()).path("empNo").asString());
    }
  }

  @ParameterizedTest
  @CsvSource({"no_echo, true", "match, true", "missing_zero, false", "mismatch, false"})
  void numericSsoAndQrShareOnlyTheExactEmployeeBinding(String echo, boolean accepted)
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String employee = "001234", padded = "\u3000" + employee + "\u00a0";
      String replacement = "\u00a0" + f.replacement + "\u3000";
      f.expectedVerifyAccount.set(employee);
      f.scanEmployee.set(padded);
      when(f.hooks.resolveUacEmployee(UUID.fromString(f.provider), employee))
          .thenReturn(Optional.of(f.account));
      boolean noEcho = "no_echo".equals(echo);
      var bo = Json.object("code", "0000", "token", noEcho ? f.token : replacement);
      if (!noEcho) {
        bo.put(
            "user",
            switch (echo) {
              case "match" -> padded;
              case "missing_zero" -> "\u300001234\u00a0";
              case "mismatch" -> "\u3000001235\u00a0";
              default -> throw new AssertionError(echo);
            });
      }
      var response = Json.object("code", Json.object("code", "0000"), "bo", bo);
      if (noEcho) response.set("other", Json.object("token", replacement));
      f.verifyBody.set(response);
      var cookies =
          Json.object(
              "test_portal_token", List.of(f.token), "test_portal_account", List.of(padded));
      var nav = navigation(f, "true");
      var issued = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
      var prepared = prepare(f, nav, issued, "auto", null, null);
      var verified = f.call(() -> nav.verify(prepared, cookies));
      var result =
          f.call(() -> nav.finish(prepared, verified, issued.path("transactionCookie").asString()));
      assertEquals(accepted, verified.path("success").asBoolean());
      assertEquals(accepted ? "authenticated" : "scan_required", result.state());
      if (accepted) {
        var session = result.result().session().session();
        assertEquals(f.account.toString(), session.path("accountId").asString());
        var credential = f.read(session.path("sessionId").asString());
        assertEquals(employee, credential.path("empNo").asString());
        assertEquals(replacement, credential.path("token").asString());
      } else {
        assertTrue(f.call(() -> store.tx(() -> store.all("session").isEmpty())));
      }
      var qr = f.login().session().session();
      assertEquals(f.account.toString(), qr.path("accountId").asString());
      assertEquals(employee, f.read(qr.path("sessionId").asString()).path("empNo").asString());
    }
  }

  @Test
  void retentionBatchIsBoundedWithNestedLoopPlans() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      f.call(
          () ->
              store.tx(
                  () -> {
                    var tables =
                        List.of(
                            "login_tx",
                            "uac_challenge",
                            "uac_navigation",
                            "uac_suppression",
                            "uac_job");
                    for (String table : tables)
                      for (int i = 0; i < 61; i++)
                        store.insert(
                            table,
                            UUID.randomUUID().toString(),
                            Json.object(
                                "bindingHash",
                                "expired",
                                "providerId",
                                f.provider,
                                "uacPendingAccountId",
                                f.account.toString(),
                                "nextAt",
                                f.time.instant().toString()),
                            f.time.instant().minusSeconds(1));
                    store.networkJdbc().execute("SET LOCAL enable_hashjoin=off");
                    store.networkJdbc().execute("SET LOCAL enable_mergejoin=off");
                    store.networkJdbc().execute("SET LOCAL enable_material=off");
                    for (String table : tables)
                      assertEquals(
                          61, store.matching(table, "bindingHash", "expired").size(), table);
                    assertEquals(250, store.cleanUac(f.time.instant()));
                    for (String table : tables)
                      assertEquals(
                          11, store.matching(table, "bindingHash", "expired").size(), table);
                    return null;
                  }));
    }
  }

  @Test
  void reviewM1RetentionIsBoundedTenantScopedAndErasesExpiredSessionRecovery() throws Exception {
    try (var f = new Fixture("token-verify", 3);
        var other = new Fixture("token-verify", 3)) {
      var challenge = f.begin();
      f.run();
      var logged = f.complete(challenge);
      String id = challenge.challenge().path("id").asString();
      assertTrue(
          f.call(() -> store.tx(() -> store.byId("uac_challenge", id, false))).has("issued"));
      var untouched = other.begin();
      f.call(
          () ->
              store.tx(
                  () -> {
                    for (int i = 0; i < 61; i++)
                      store.insert(
                          "uac_navigation",
                          UUID.randomUUID().toString(),
                          Json.object("bindingHash", "expired"),
                          f.time.instant().minusSeconds(1));
                    return null;
                  }));
      f.time.advance(121);
      f.call(() -> store.tx(() -> store.cleanUac(f.time.instant())));
      assertNull(f.call(() -> store.tx(() -> store.byId("uac_challenge", id, false))));
      assertEquals(
          11,
          f.call(
              () ->
                  store.tx(
                      () -> store.matching("uac_navigation", "bindingHash", "expired").size())));
      assertNotNull(
          other.call(
              () ->
                  store.tx(
                      () ->
                          store.byId(
                              "uac_challenge",
                              untouched.challenge().path("id").asString(),
                              false))));
      String sid = logged.session().session().path("sessionId").asString();
      assertNotNull(f.read(sid));
      f.call(
          () ->
              store.tx(
                  () -> {
                    var session = store.byId("session", sid, false);
                    var credential =
                        store.byId(
                            "uac_credential", session.path("uacCredentialId").asString(), true);
                    f.sessions.revokeOne(session, "security");
                    credential.put("invalid", true);
                    credential.put("expiresAt", f.time.instant().minusSeconds(1).toString());
                    store.save("uac_credential", credential);
                    return null;
                  }));
      f.call(() -> store.tx(() -> store.cleanUac(f.time.instant())));
      assertFalse(f.session(sid).has("uacCredentialId"));
      assertFalse(
          f.call(() -> store.tx(() -> store.all("uac_credential"))).stream()
              .anyMatch(c -> c.path("invalid").asBoolean()));
    }
  }

  @Test
  void reviewL2DeviceCodeIgnoresOldRowsRejectsAmbiguityAndLimitsAnonymousRequests()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var nav = navigation(f, "true");
      String live = UUID.randomUUID().toString();
      f.call(
          () ->
              store.tx(
                  () -> {
                    for (String status : List.of("used", "expired", "pending")) {
                      Instant expiry =
                          status.equals("expired")
                              ? f.time.instant().minusSeconds(1)
                              : f.time.instant().plusSeconds(600);
                      store.insert(
                          "oauth_grant",
                          status.equals("pending") ? live : UUID.randomUUID().toString(),
                          Json.object(
                              "kind",
                              "device",
                              "userCode",
                              "BCDF-GHJK",
                              "status",
                              "pending",
                              "used",
                              status.equals("used"),
                              "expiresAt",
                              expiry.toString()),
                          expiry);
                    }
                    return null;
                  }));
      var input = navigationInput(f, "device").put("userCode", "BCDF-GHJK");
      assertNotNull(f.call(() -> nav.issue(input, true)));
      f.call(
          () ->
              store.tx(
                  () ->
                      store.insert(
                          "oauth_grant",
                          UUID.randomUUID().toString(),
                          Json.object(
                              "kind",
                              "device",
                              "userCode",
                              "BCDFGHJK",
                              "status",
                              "pending",
                              "expiresAt",
                              f.time.instant().plusSeconds(600).toString()),
                          f.time.instant().plusSeconds(600))));
      assertEquals(
          "common.not_found",
          assertThrows(
                  AurigaException.class,
                  () ->
                      f.call(
                          () ->
                              nav.issue(
                                  navigationInput(f, "device").put("userCode", "BCDF-GHJK"), true)))
              .errorCode()
              .code());
      for (int i = 0; i < 28; i++)
        assertThrows(
            AurigaException.class,
            () ->
                f.call(
                    () ->
                        nav.issue(
                            navigationInput(f, "device").put("userCode", "BCDF-GHJK"), true)));
      assertEquals(
          "common.rate_limited",
          assertThrows(
                  AurigaException.class,
                  () ->
                      f.call(
                          () ->
                              nav.issue(
                                  navigationInput(f, "device").put("userCode", "BCDFGHJK"), true)))
              .errorCode()
              .code());
    }
  }

  @Test
  void reviewM1UnusedCredentialsRetireWhileLiveSourcesKeepTheirCredential() throws Exception {
    try (var f = new Fixture("token-verify", 3);
        var live = new Fixture("token-verify", 3)) {
      var logged = f.login();
      String sid = logged.session().session().path("sessionId").asString();
      String credential = f.session(sid).path("uacCredentialId").asString();
      var other = live.login();
      String otherSid = other.session().session().path("sessionId").asString();
      f.call(
          () ->
              store.tx(
                  () -> {
                    f.sessions.revokeOne(f.session(sid), "logout");
                    return null;
                  }));
      live.call(
          () ->
              store.tx(
                  () -> {
                    var source = store.byId("session", otherSid, true);
                    source.put("idleExpiresAt", live.time.instant().plusSeconds(604800).toString());
                    store.save("session", source);
                    return null;
                  }));
      f.time.advance(86401);
      live.time.advance(86401);
      f.run();
      live.run();
      assertTrue(
          f.call(() -> store.tx(() -> store.byId("uac_credential", credential, false)))
              .path("invalid")
              .asBoolean());
      assertNotNull(live.read(otherSid));
      f.time.advance(86401);
      f.run();
      assertNull(f.call(() -> store.tx(() -> store.byId("uac_credential", credential, false))));
      assertFalse(f.session(sid).has("uacCredentialId"));
    }
  }

  @Test
  void reviewCrossSiteNavigationAllowsQrAndExplicitContinueButNeverAutoSso() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var nav = navigation(f, "true");
      var input = navigationInput(f, "portal");
      input.withObject("/fetchMetadata").put("site", "cross-site");
      var issued = f.call(() -> nav.issue(input, false));
      assertFalse(issued.path("context").path("autoEligible").asBoolean());
      assertFalse(prepare(f, nav, issued, "auto", null, null).attempt());
      assertEquals(0, f.verifications.get());
      input.put("requestId", UUID.randomUUID().toString());
      var next = f.call(() -> nav.issue(input, false));
      var prepared = prepare(f, nav, next, "continue", null, null);
      assertTrue(prepared.attempt());
      assertEquals(
          "authenticated",
          f.call(
                  () ->
                      nav.finish(
                          prepared,
                          nav.verify(prepared, ssoCookies(f)),
                          next.path("transactionCookie").asString()))
              .state());
      assertNotNull(f.begin());
    }
  }

  @Test
  void navigationCsrfOriginBindingAndReplacementFailClosed() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var nav = navigation(f, "true");
      var input = navigationInput(f, "portal");
      var issued = f.call(() -> nav.issue(input, false));
      var body = ssoInput(f, issued, "auto");
      String binding = issued.path("transactionCookie").asString(),
          csrf = issued.path("csrfCookie").asString();
      assertEquals(
          "common.forbidden",
          assertThrows(
                  AurigaException.class,
                  () ->
                      f.call(
                          () ->
                              nav.prepare(
                                  body,
                                  binding,
                                  csrf,
                                  Secrets.random(),
                                  null,
                                  null,
                                  "https://portal.example.com")))
              .errorCode()
              .code());
      assertEquals(
          "common.forbidden",
          assertThrows(
                  AurigaException.class,
                  () ->
                      f.call(
                          () ->
                              nav.prepare(
                                  body,
                                  binding,
                                  csrf,
                                  csrf,
                                  null,
                                  null,
                                  "https://other.example.com")))
              .errorCode()
              .code());
      assertEquals(
          "common.forbidden",
          assertThrows(
                  AurigaException.class,
                  () ->
                      f.call(
                          () ->
                              nav.prepare(
                                  body,
                                  Secrets.random(),
                                  csrf,
                                  csrf,
                                  null,
                                  null,
                                  "https://portal.example.com")))
              .errorCode()
              .code());
      var next = navigationInput(f, "portal");
      next.put("transactionCookie", binding);
      next.put("csrfCookie", csrf);
      var replacement = f.call(() -> nav.issue(next, false));
      assertEquals(csrf, replacement.path("csrfCookie").asString());
      assertNotEquals(binding, replacement.path("transactionCookie").asString());
      assertThrows(AurigaException.class, () -> prepare(f, nav, issued, "auto", null, null));
      assertEquals(0, f.verifications.get());
      TenantContext.run(
          UUID.randomUUID(),
          () ->
              assertThrows(
                  AurigaException.class,
                  () ->
                      nav.prepare(
                          body, binding, csrf, csrf, null, null, "https://portal.example.com")));
    }
  }

  @Test
  void logoutSuppressionPersistsAcrossExplicitLoginAndExpiredOldCookieNeverRestoresAuto()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var nav = navigation(f, "true");
      String suppression = f.call(() -> store.tx(() -> nav.suppress("https://portal.example.com")));
      var input = navigationInput(f, "portal");
      input.put("suppressionCookie", suppression);
      var issued = f.call(() -> nav.issue(input, false));
      assertTrue(issued.path("context").path("autoSuppressed").asBoolean());
      var auto = prepare(f, nav, issued, "auto", suppression, null);
      assertFalse(auto.attempt());
      var skipped =
          f.call(
              () ->
                  nav.finish(
                      auto,
                      nav.verify(auto, ssoCookies(f)),
                      issued.path("transactionCookie").asString()));
      assertEquals("scan_required", skipped.state());
      assertEquals(0, f.verifications.get());
      var second = navigationInput(f, "portal");
      second.put("suppressionCookie", suppression);
      var explicit = f.call(() -> nav.issue(second, false));
      var prepared = prepare(f, nav, explicit, "continue", suppression, null);
      var verified = f.call(() -> nav.verify(prepared, ssoCookies(f)));
      assertEquals(
          "authenticated",
          f.call(
                  () ->
                      nav.finish(prepared, verified, explicit.path("transactionCookie").asString()))
              .state());
      assertTrue(
          f.call(() -> store.tx(() -> nav.suppressed(suppression, "https://portal.example.com"))));
      f.time.advance(86401);
      assertTrue(
          f.call(() -> store.tx(() -> nav.suppressed(suppression, "https://portal.example.com"))));
    }
  }

  @Test
  void deviceNavigationCanSignInTheBrowserButStillNeverApprovesTheDevice() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var nav = navigation(f, "true");
      String id = UUID.randomUUID().toString();
      f.call(
          () ->
              store.tx(
                  () -> {
                    store.insert(
                        "oauth_grant",
                        id,
                        Json.object(
                            "kind",
                            "device",
                            "clientId",
                            "test-client",
                            "userCode",
                            "BCDF-GHJK",
                            "status",
                            "pending",
                            "used",
                            false,
                            "expiresAt",
                            f.time.instant().plusSeconds(600).toString()),
                        f.time.instant().plusSeconds(600));
                    return null;
                  }));
      var input = navigationInput(f, "device");
      input.put("userCode", "BCDF-GHJK");
      ((ObjectNode) input.path("fetchMetadata")).put("site", "cross-site");
      assertThrows(AurigaException.class, () -> f.call(() -> nav.issue(input, false)));
      var legacy = navigationInput(f, "device");
      legacy.put("deviceGrantId", id);
      assertThrows(AurigaException.class, () -> f.call(() -> nav.issue(legacy, false)));
      var issued = f.call(() -> nav.issue(input, true));
      assertFalse(issued.toString().contains("deviceGrantId"));
      assertFalse(issued.path("context").path("autoEligible").asBoolean());
      var auto = prepare(f, nav, issued, "auto", null, null);
      assertFalse(auto.attempt());
      assertFalse(f.call(() -> nav.verify(auto, ssoCookies(f))).path("success").asBoolean());
      assertEquals(0, f.verifications.get());
      var next = navigationInput(f, "device");
      next.put("userCode", "BCDF-GHJK");
      ((ObjectNode) next.path("fetchMetadata")).remove("user");
      var desktop = f.call(() -> nav.issue(next, true));
      assertTrue(desktop.path("context").path("autoEligible").asBoolean());
      var prepared = prepare(f, nav, desktop, "auto", null, null);
      JsonNode verified = f.call(() -> nav.verify(prepared, ssoCookies(f)));
      assertEquals(
          "authenticated",
          f.call(() -> nav.finish(prepared, verified, desktop.path("transactionCookie").asString()))
              .state());
      f.call(
          () ->
              store.tx(
                  () -> {
                    assertEquals(
                        "pending", store.get("oauth_grant", id, false).path("status").asString());
                    return null;
                  }));
      var forged = navigationInput(f, "device");
      forged.put("userCode", "BCDF-GHJK");
      forged.put("deviceGrantId", id);
      assertThrows(AurigaException.class, () -> f.call(() -> nav.issue(forged, true)));
      TenantContext.run(
          UUID.randomUUID(),
          () ->
              assertEquals(
                  "common.not_found",
                  assertThrows(AurigaException.class, () -> nav.issue(input, true))
                      .errorCode()
                      .code()));
    }
  }

  @Test
  void missingCookiesDisabledSsoAndExistingSessionDoNotCallUpstreamOrSwitchIdentity()
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      var off = navigation(f, "false");
      var issued = f.call(() -> off.issue(navigationInput(f, "portal"), false));
      var skipped = prepare(f, off, issued, "continue", null, null);
      assertFalse(skipped.attempt());
      assertFalse(f.call(() -> off.verify(skipped, ssoCookies(f))).path("success").asBoolean());
      var nav = navigation(f, "true");
      var empty = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
      var noCookies = prepare(f, nav, empty, "auto", null, null);
      assertFalse(f.call(() -> nav.verify(noCookies, Json.object())).path("success").asBoolean());
      assertEquals(0, f.verifications.get());
      var existing = f.login();
      var next = f.call(() -> nav.issue(navigationInput(f, "portal"), false));
      var keep = prepare(f, nav, next, "auto", null, existing.session().cookie());
      assertFalse(keep.attempt());
      var kept =
          f.call(
              () ->
                  nav.finish(
                      keep,
                      nav.verify(keep, ssoCookies(f)),
                      next.path("transactionCookie").asString()));
      assertEquals("authenticated", kept.state());
      assertNull(kept.result().session());
      assertEquals(0, f.verifications.get());
      f.call(
          () ->
              store.tx(
                  () -> {
                    assertEquals(1, store.all("session").size());
                    return null;
                  }));
    }
  }

  @Test
  void lateResponseCannotReviveLogoutAndOtherReplicaDoesNotSendConcurrentVerification()
      throws Exception {
    try (var f = new Fixture("token-verify", 3);
        var pool = Executors.newSingleThreadExecutor()) {
      String sid = f.login().session().session().path("sessionId").asString();
      f.run();
      f.time.advance(7231);
      var entered = new CountDownLatch(1);
      var release = new CountDownLatch(1);
      f.verifyEntered.set(entered);
      f.verifyRelease.set(release);
      var running = pool.submit(f::run);
      assertTrue(entered.await(10, TimeUnit.SECONDS));
      var replica = new UacWorker(f.uac, f.audit);
      try {
        f.call(replica::runOnce);
      } finally {
        replica.destroy();
      }
      assertEquals(1, f.verifications.get());
      f.call(
          () ->
              store.tx(
                  () -> {
                    f.sessions.revokeOne(store.byId("session", sid, true), "logout");
                    return null;
                  }));
      release.countDown();
      running.get(15, TimeUnit.SECONDS);
      assertTrue(f.session(sid).path("revoked").asBoolean());
      assertThrows(AurigaException.class, () -> f.read(sid));
      f.call(
          () ->
              store.tx(
                  () -> {
                    var credential =
                        store.byId(
                            "uac_credential",
                            f.session(sid).path("uacCredentialId").asString(),
                            false);
                    assertEquals(1, credential.path("version").asInt());
                    return null;
                  }));
    }
  }

  static LoginManager.Result adminLogin(Fixture f) {
    var challenge =
        f.call(
            () ->
                f.flow.create(
                    Json.object("providerId", f.provider),
                    "admin",
                    "https://portal.example.com",
                    "127.0.0.1",
                    null,
                    null));
    f.run();
    return f.call(
        () ->
            f.flow.complete(
                challenge.challenge().path("id").asString(),
                challenge.binding(),
                "admin",
                "https://portal.example.com"));
  }

  static AurigaPrincipal adminCaller(Fixture f, String sid) {
    return new AurigaPrincipal(
        f.account.toString(),
        f.tenant,
        PrincipalType.USER,
        TokenContext.ADMIN,
        sid,
        null,
        "member",
        List.of("admin"),
        Set.of(),
        f.time.instant(),
        null,
        UUID.randomUUID().toString());
  }

  static LoginManager.Result beginStepUp(Fixture f, String sid, String provider) {
    return f.call(
        () ->
            RequestContext.start("test-stepup", null)
                .withPrincipal(adminCaller(f, sid))
                .call(
                    () ->
                        f.login.begin(
                            Json.object("providerId", provider, "purpose", "stepup"),
                            "admin",
                            "127.0.0.1",
                            "test",
                            "https://portal.example.com",
                            null)));
  }

  static LoginManager.Result totpStepUp(Fixture f, LoginManager.Result pending, String secret) {
    return f.call(
        () ->
            f.login.advance(
                pending.transaction().path("id").asString(),
                pending.bindingCookie(),
                Json.object(
                    "type",
                    "form",
                    "formId",
                    pending.transaction().path("step").path("formId"),
                    "values",
                    Json.object("otp", Totp.code(secret, f.time.instant().getEpochSecond() / 30))),
                false));
  }

  @ParameterizedTest
  @CsvSource({"true", "false"})
  void sharedDshStepUpPersistsInPostgresAndPreservesPortalAndDesktop(boolean bootstrap)
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String portal = f.login().session().session().path("sessionId").asString();
      String admin = adminLogin(f).session().session().path("sessionId").asString();
      String device = UUID.randomUUID().toString();
      f.call(
          () ->
              store.tx(
                  () ->
                      store.insert(
                          "device",
                          device,
                          Json.object(
                              "deviceId",
                              device,
                              "sessionId",
                              portal,
                              "accountId",
                              f.account.toString(),
                              "revoked",
                              false),
                          null)));
      String enrolled = Totp.generate();
      if (!bootstrap)
        f.call(
            () ->
                store.tx(
                    () -> {
                      f.team.enrollFirstTotp(
                          f.account,
                          enrolled,
                          Totp.code(enrolled, f.time.instant().getEpochSecond() / 30));
                      return null;
                    }));
      f.time.advance(bootstrap ? 31 : 601);
      var pending = beginStepUp(f, admin, f.provider);
      String secret =
          bootstrap
              ? f.call(
                  () ->
                      store.tx(
                          () ->
                              f.secrets.decrypt(
                                  store
                                      .get(
                                          "login_tx",
                                          pending.transaction().path("id").asString(),
                                          false)
                                      .path("firstTotpSecret")
                                      .asString(),
                                  "login:"
                                      + f.tenant
                                      + ":"
                                      + pending.transaction().path("id").asString()
                                      + ":first-totp")))
              : enrolled;
      assertEquals(
          "completed", totpStepUp(f, pending, secret).transaction().path("status").asString());
      assertEquals(f.time.instant().toString(), f.session(admin).path("stepUpAt").asString());
      f.call(
          () ->
              store.tx(
                  () -> {
                    assertNotNull(f.sessions.activeById(portal));
                    assertFalse(store.get("device", device, false).path("revoked").asBoolean());
                    return null;
                  }));
      f.time.advance(31);
      var next = beginStepUp(f, admin, f.provider);
      f.call(
          () ->
              store.tx(
                  () -> {
                    var credential =
                        store.byId(
                            "uac_credential",
                            f.session(admin).path("uacCredentialId").asString(),
                            true);
                    credential.put("invalid", true);
                    store.save("uac_credential", credential);
                    return null;
                  }));
      assertEquals("failed", totpStepUp(f, next, secret).transaction().path("status").asString());
    }
  }

  @Test
  void sharedDshStepUpRejectsExpiredPrimaryNonUacAndDifferentProviderInPostgres() throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String admin = adminLogin(f).session().session().path("sessionId").asString();
      f.time.advance(601);
      assertEquals(
          "iam.step_up_required",
          assertThrows(AurigaException.class, () -> beginStepUp(f, admin, f.provider))
              .errorCode()
              .code());
      String other = UUID.randomUUID().toString();
      f.call(
          () ->
              store.tx(
                  () ->
                      store.insert(
                          "idp_provider",
                          other,
                          Json.object("providerId", other, "connectorType", "uac", "enabled", true),
                          null)));
      assertEquals(
          "iam.unauthenticated",
          assertThrows(AurigaException.class, () -> beginStepUp(f, admin, other))
              .errorCode()
              .code());
      UUID nonUacProvider = UUID.randomUUID();
      f.call(
          () ->
              store.tx(
                  () ->
                      store.insert(
                          "idp_provider",
                          nonUacProvider.toString(),
                          Json.object(
                              "providerId",
                              nonUacProvider.toString(),
                              "connectorType",
                              "team-account",
                              "enabled",
                              true),
                          null)));
      String nonUac =
          f.call(
                  () ->
                      store.tx(
                          () ->
                              f.sessions.create(
                                  f.account,
                                  nonUacProvider,
                                  "admin",
                                  false,
                                  Duration.ofDays(1),
                                  Duration.ofDays(1))))
              .session()
              .path("sessionId")
              .asString();
      assertEquals(
          "iam.unauthenticated",
          assertThrows(AurigaException.class, () -> beginStepUp(f, nonUac, f.provider))
              .errorCode()
              .code());
    }
  }

  @ParameterizedTest
  @CsvSource({"false", "true"})
  void sharedDshPasskeyOnlyAccountCompletesBoundAssertionInPostgres(boolean wrongAccount)
      throws Exception {
    try (var f = new Fixture("token-verify", 3)) {
      String admin = adminLogin(f).session().session().path("sessionId").asString();
      var authenticator = new StepUpPasskeyFixture();
      f.call(
          () ->
              store.tx(
                  () -> {
                    String teamProvider = UUID.randomUUID().toString();
                    store.insert(
                        "idp_provider",
                        teamProvider,
                        Json.object(
                            "providerId",
                            teamProvider,
                            "connectorType",
                            "team-account",
                            "enabled",
                            true,
                            "config",
                            f.secrets.encrypt(
                                Json.object(
                                        "rpId",
                                        "portal.example.com",
                                        "origins",
                                        List.of("https://portal.example.com"))
                                    .toString(),
                                "provider:" + f.tenant + ":" + teamProvider)),
                        null);
                    authenticator.enroll(store, f.account);
                    return null;
                  }));
      f.time.advance(601);
      var pending = beginStepUp(f, admin, f.provider);
      assertEquals("webauthn", pending.transaction().path("step").path("type").asString());
      assertFalse(pending.transaction().toString().contains("first_totp"));
      var input =
          Json.object(
              "type",
              "webauthn",
              "credential",
              authenticator.assertion(
                  pending.transaction().path("step").path("publicKey"),
                  wrongAccount ? UUID.randomUUID() : f.account));
      var done =
          f.call(
              () ->
                  f.login.advance(
                      pending.transaction().path("id").asString(),
                      pending.bindingCookie(),
                      input,
                      false));
      assertEquals(
          wrongAccount ? "failed" : "completed", done.transaction().path("status").asString());
      if (wrongAccount) assertFalse(f.session(admin).has("stepUpAt"));
      else assertEquals(f.time.instant().toString(), f.session(admin).path("stepUpAt").asString());
      assertFalse(f.call(() -> store.tx(() -> f.team.hasTotp(f.account))));
    }
  }
}
