package auriga.iam;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import auriga.common.audit.AuditLogger;
import auriga.common.context.TenantContext;
import auriga.common.events.EventPublisher;
import auriga.common.persistence.CommonMigrations;
import auriga.common.persistence.TenantTransactionManager;
import auriga.common.persistence.UuidV7;
import auriga.contracts.iam.v1.IntrospectSessionRequest;
import auriga.contracts.iam.v1.SessionAudience;
import auriga.testsupport.PostgresExtension;
import com.zaxxer.hikari.HikariDataSource;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Supplier;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import tools.jackson.databind.node.ObjectNode;

/**
 * Regression test reproducing the production Hikari pool starvation + row-lock circular wait under
 * a deliberately tiny 2-connection pool. Without prefetching the signing key outside the
 * transaction, concurrent OAuth refresh or session introspect calls deadlock until Hikari times
 * out.
 */
@ExtendWith(PostgresExtension.class)
class OAuthPoolDeadlockPostgresTest {
  static PostgresExtension.ServiceRoles roles;
  HikariDataSource source;
  IamStore store;
  Secrets secrets;
  SigningKeys keys;
  TokenService tokens;
  SessionManager sessions;
  OAuthProvider oauth;
  OAuthController controller;
  final ContractSchemas schemas = new ContractSchemas();
  final AdminCsrfPostgresTest.Time clock = new AdminCsrfPostgresTest.Time();
  UUID tenant;
  UUID accountId;
  UUID providerId;

  @BeforeAll
  static void migrate() {
    roles =
        PostgresExtension.serviceRoles(
            OAuthPoolDeadlockPostgresTest.class,
            "oauth_pool_deadlock_owner",
            "oauth_pool_deadlock_app",
            "iam");
    CommonMigrations.migrate(roles.owner().dataSource(), "iam");
    CommonMigrations.serviceFlyway(
            Flyway.configure()
                .dataSource(roles.owner().dataSource())
                .schemas("iam")
                .locations("classpath:db/iam")
                .load())
        .migrate();
  }

  @BeforeEach
  void open() {
    tenant = UUID.randomUUID();
    accountId = UUID.randomUUID();
    providerId = UUID.randomUUID();
    clock.now = Instant.now();
    source = new HikariDataSource();
    source.setJdbcUrl(roles.runtime().jdbcUrl());
    source.setMaximumPoolSize(2);
    source.setConnectionTimeout(3_000L);
    store = new IamStore(new JdbcTemplate(source), new TenantTransactionManager(source));
    byte[] raw = new byte[32];
    new java.security.SecureRandom().nextBytes(raw);
    secrets = new Secrets(Base64.getEncoder().encodeToString(raw));
    keys = new SigningKeys(store, secrets, clock, Duration.ofSeconds(30));
    String kid = keys.publishNext();
    clock.now = clock.now.plusSeconds(31);
    keys.activate(kid);
    tokens =
        new TokenService(
            keys,
            schemas,
            (t, s, c) -> Set.of("auriga.connect", "workspace.read"),
            clock,
            "https://iam.example.com",
            Map.of("edge", Secrets.hash("test-secret")),
            List.of("https://portal.example.com"));
    AuditLogger audit = mock(AuditLogger.class);
    EventPublisher events = (type, subject, data, version) -> UuidV7.next();
    sessions =
        new SessionManager(
            store, new PostgresSessionKv(store, schemas, clock), tokens, clock, events, audit);
    oauth =
        new OAuthProvider(
            store,
            sessions,
            tokens,
            clock,
            List.of(
                new OAuthClient(
                    "example-client",
                    tenant,
                    null,
                    Set.of("https://client.example.com/callback"),
                    Set.of("openid", "offline_access", "auriga.connect"),
                    Set.of("authorization_code", "refresh_token"),
                    false)));
    RequestIdentity requests = mock(RequestIdentity.class);
    when(requests.call(any(), any()))
        .thenAnswer(i -> TenantContext.call(tenant, () -> ((Supplier<?>) i.getArgument(1)).get()));
    controller = new OAuthController(oauth, keys, requests, store, sessions);

    TenantContext.call(
        tenant,
        () ->
            store.tx(
                () -> {
                  store.insert(
                      "idp_provider",
                      providerId.toString(),
                      Json.object(
                          "providerId",
                          providerId.toString(),
                          "connectorType",
                          "team-account",
                          "enabled",
                          true,
                          "display",
                          Json.object("name", Json.object("en", "Team")),
                          "config",
                          secrets.encrypt("{}", "provider:" + providerId)),
                      null);
                  store.insert(
                      "account",
                      accountId.toString(),
                      Json.object(
                          "accountId",
                          accountId.toString(),
                          "status",
                          "active",
                          "memberType",
                          "member"),
                      null);
                  return null;
                }));
  }

  @AfterEach
  void close() {
    if (source != null) source.close();
  }

  @Test
  void concurrentOAuthRefreshDoesNotDeadlockTinyPoolEvenWhenKeyCacheCold() throws Exception {
    SessionManager.Issued issued =
        TenantContext.call(
            tenant,
            () ->
                sessions.withSigningKey(
                    () ->
                        store.tx(
                            () ->
                                sessions.create(
                                    accountId,
                                    providerId,
                                    "portal",
                                    false,
                                    Duration.ofHours(8),
                                    Duration.ofHours(2)))));
    String refreshToken = Secrets.random();
    TenantContext.call(
        tenant,
        () ->
            store.tx(
                () ->
                    store.insert(
                        "oauth_grant",
                        Secrets.hash(refreshToken),
                        Json.object(
                            "kind",
                            "refresh",
                            "clientId",
                            "example-client",
                            "sessionId",
                            issued.session().path("sessionId").asString(),
                            "scope",
                            "openid offline_access",
                            "expiresAt",
                            clock.instant().plusSeconds(3600).toString(),
                            "used",
                            false),
                        clock.instant().plusSeconds(3600))));

    // Force SigningKeys cache miss right before the concurrent burst.
    clock.now = clock.now.plusSeconds(15);

    int concurrency = 8;
    CountDownLatch start = new CountDownLatch(1);
    ExecutorService exec = Executors.newFixedThreadPool(concurrency);
    try {
      List<Future<ObjectNode>> futures = new ArrayList<>();
      for (int i = 0; i < concurrency; i++) {
        futures.add(
            exec.submit(
                () -> {
                  start.await();
                  MockHttpServletRequest req = new MockHttpServletRequest("POST", "/oauth2/token");
                  req.setParameter("grant_type", "refresh_token");
                  req.setParameter("client_id", "example-client");
                  req.setParameter("refresh_token", refreshToken);
                  return controller
                      .token(
                          Map.of(
                              "grant_type", "refresh_token",
                              "client_id", "example-client",
                              "refresh_token", refreshToken),
                          req)
                      .getBody();
                }));
      }
      start.countDown();
      int succeeded = 0;
      int invalidGrant = 0;
      for (Future<ObjectNode> f : futures) {
        ObjectNode body = f.get(10, TimeUnit.SECONDS);
        if (body.has("access_token")) succeeded++;
        else if ("invalid_grant".equals(body.path("error").asString())) invalidGrant++;
        else fail("Unexpected response: " + body);
      }
      assertEquals(1, succeeded, "Exactly one concurrent refresh should succeed");
      assertEquals(concurrency - 1, invalidGrant, "Remaining refreshes should cleanly fail");
    } finally {
      exec.shutdownNow();
    }
  }

  @Test
  void concurrentSessionIntrospectNearExpiryDoesNotDeadlockTinyPool() throws Exception {
    SessionManager.Issued issued =
        TenantContext.call(
            tenant,
            () ->
                sessions.withSigningKey(
                    () ->
                        store.tx(
                            () ->
                                sessions.create(
                                    accountId,
                                    providerId,
                                    "portal",
                                    false,
                                    Duration.ofHours(8),
                                    Duration.ofHours(4)))));

    String originalAccessToken = issued.session().path("accessToken").asString();
    Instant accessExp = Instant.parse(issued.session().path("accessTokenExpiresAt").asString());
    clock.now = accessExp.minusSeconds(30);

    int concurrency = 8;
    CountDownLatch start = new CountDownLatch(1);
    ExecutorService exec = Executors.newFixedThreadPool(concurrency);
    try {
      List<Future<String>> futures = new ArrayList<>();
      for (int i = 0; i < concurrency; i++) {
        futures.add(
            exec.submit(
                () -> {
                  start.await();
                  var resp =
                      TenantContext.call(
                          tenant,
                          () ->
                              sessions.introspect(
                                  IntrospectSessionRequest.newBuilder()
                                      .setSessionToken(issued.cookie())
                                      .setAudience(SessionAudience.SESSION_AUDIENCE_PORTAL)
                                      .build()));
                  assertTrue(resp.getActive());
                  return resp.getAccessToken();
                }));
      }
      start.countDown();
      for (Future<String> f : futures) {
        String refreshed = f.get(10, TimeUnit.SECONDS);
        assertFalse(refreshed.isBlank());
        assertNotEquals(
            originalAccessToken, refreshed, "Near-expiry introspect must issue a refreshed token");
      }
    } finally {
      exec.shutdownNow();
    }
  }

  @Test
  void afterConnectionReleasedRunsIsolatedWorkOnSingleConnectionPool() {
    try (HikariDataSource tiny = new HikariDataSource()) {
      tiny.setJdbcUrl(roles.runtime().jdbcUrl());
      tiny.setMaximumPoolSize(1);
      tiny.setConnectionTimeout(2_000L);
      IamStore tinyStore = new IamStore(new JdbcTemplate(tiny), new TenantTransactionManager(tiny));
      var executed = new java.util.concurrent.atomic.AtomicBoolean(false);
      TenantContext.call(
          tenant,
          () ->
              tinyStore.tx(
                  () -> {
                    tinyStore.afterConnectionReleased(
                        () ->
                            tinyStore.isolated(
                                SigningKeys.PLATFORM,
                                () -> {
                                  executed.set(true);
                                  return tinyStore.all("signing_key");
                                }));
                    assertFalse(
                        executed.get(),
                        "Callback must wait until outer tx releases its connection");
                    return null;
                  }));
      assertTrue(executed.get(), "Callback must run synchronously after connection release");
    }
  }

  @Test
  void externalTransactionAfterCompletionDoesNotDeadlockSingleConnectionPool() throws Exception {
    try (HikariDataSource tiny = new HikariDataSource()) {
      tiny.setJdbcUrl(roles.runtime().jdbcUrl());
      tiny.setMaximumPoolSize(1);
      tiny.setConnectionTimeout(2_000L);
      var txManager = new TenantTransactionManager(tiny);
      IamStore tinyStore = new IamStore(new JdbcTemplate(tiny), txManager);
      var externalTx = new org.springframework.transaction.support.TransactionTemplate(txManager);
      var completed = new CountDownLatch(1);
      var failure = new java.util.concurrent.atomic.AtomicReference<Throwable>();

      TenantContext.call(
          tenant,
          () ->
              externalTx.execute(
                  status -> {
                    tinyStore.tx(
                        () -> {
                          org.springframework.transaction.support.TransactionSynchronizationManager
                              .registerSynchronization(
                                  new org.springframework.transaction.support
                                      .TransactionSynchronization() {
                                    @Override
                                    public void afterCompletion(int completionStatus) {
                                      tinyStore.afterConnectionReleased(
                                          () -> {
                                            try {
                                              tinyStore.isolated(
                                                  SigningKeys.PLATFORM,
                                                  () -> tinyStore.all("signing_key"));
                                            } catch (Throwable t) {
                                              failure.set(t);
                                            } finally {
                                              completed.countDown();
                                            }
                                          });
                                    }
                                  });
                          return null;
                        });
                    return null;
                  }));

      assertTrue(
          completed.await(5, TimeUnit.SECONDS),
          "External transaction afterCompletion isolated work must complete on 1-connection pool");
      assertNull(failure.get(), "Post-release isolated work should succeed without timeout");
    }
  }
}
