package auriga.iam;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import auriga.common.audit.AuditLogger;
import auriga.common.context.TenantContext;
import auriga.common.events.EventPublisher;
import auriga.common.persistence.UuidV7;
import auriga.contracts.iam.v1.IntrospectSessionRequest;
import auriga.contracts.iam.v1.SessionAudience;
import java.time.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import org.junit.jupiter.api.*;
import org.springframework.mock.web.MockHttpServletRequest;
import tools.jackson.databind.node.ObjectNode;

/**
 * Verifies that token-issuing IAM paths prefetch the signing key outside database transactions so
 * they never trigger a nested REQUIRES_NEW connection grab while holding row locks, and that
 * SigningKeys caches reads safely across rotation.
 */
class OAuthSigningKeyPrefetchTest {
  static final class MutableClock extends Clock {
    Instant now = Instant.parse("2026-01-01T00:00:00Z");

    @Override
    public ZoneId getZone() {
      return ZoneOffset.UTC;
    }

    @Override
    public Clock withZone(ZoneId zone) {
      return this;
    }

    @Override
    public Instant instant() {
      return now;
    }

    void advance(long seconds) {
      now = now.plusSeconds(seconds);
    }
  }

  private final UUID tenant = UUID.randomUUID();
  private final MutableClock clock = new MutableClock();
  private final IamStore store = mock(IamStore.class);
  private final Map<String, ObjectNode> rows = new LinkedHashMap<>();
  private final AtomicBoolean txActive = new AtomicBoolean(false);
  private final AtomicInteger isolatedCalls = new AtomicInteger(0);
  private final AtomicInteger nestedIsolatedCalls = new AtomicInteger(0);
  private final ContractSchemas schemas = new ContractSchemas();
  private final AuditLogger audit = mock(AuditLogger.class);
  private final EventPublisher events = (type, subject, data, version) -> UuidV7.next();

  private Secrets secrets;
  private SigningKeys keys;
  private TokenService tokens;
  private SessionManager sessions;
  private OAuthProvider oauth;
  private OAuthController controller;
  private UUID accountId;
  private UUID providerId;

  private String key(String table, String lookup) {
    return TenantContext.require() + ":" + table + ":" + lookup;
  }

  @BeforeEach
  void setup() {
    when(store.tx(any()))
        .thenAnswer(
            i -> {
              boolean outer = txActive.get();
              txActive.set(true);
              try {
                return ((Supplier<?>) i.getArgument(0)).get();
              } finally {
                txActive.set(outer);
              }
            });
    when(store.responseTx(any(), any()))
        .thenAnswer(
            i -> {
              boolean outer = txActive.get();
              txActive.set(true);
              try {
                return ((Supplier<?>) i.getArgument(1)).get();
              } finally {
                txActive.set(outer);
              }
            });
    when(store.tenant(any(), any()))
        .thenAnswer(
            i ->
                TenantContext.call(
                    i.getArgument(0),
                    () -> {
                      boolean outer = txActive.get();
                      txActive.set(true);
                      try {
                        return ((Supplier<?>) i.getArgument(1)).get();
                      } finally {
                        txActive.set(outer);
                      }
                    }));
    when(store.isolated(any(), any()))
        .thenAnswer(
            i -> {
              isolatedCalls.incrementAndGet();
              if (txActive.get()) nestedIsolatedCalls.incrementAndGet();
              return TenantContext.call(
                  i.getArgument(0), () -> ((Supplier<?>) i.getArgument(1)).get());
            });
    when(store.insert(anyString(), anyString(), any(), nullable(Instant.class)))
        .thenAnswer(
            i -> {
              ObjectNode n = ((ObjectNode) i.getArgument(2)).deepCopy();
              n.put("id", UuidV7.next().toString());
              rows.put(key(i.getArgument(0), i.getArgument(1)), n);
              return n.deepCopy();
            });
    when(store.get(anyString(), anyString(), anyBoolean()))
        .thenAnswer(
            i -> {
              ObjectNode n = rows.get(key(i.getArgument(0), i.getArgument(1)));
              return n == null ? null : n.deepCopy();
            });
    when(store.byId(anyString(), anyString(), anyBoolean()))
        .thenAnswer(
            i ->
                rows.entrySet().stream()
                    .filter(
                        e ->
                            e.getKey()
                                    .startsWith(
                                        TenantContext.require() + ":" + i.getArgument(0) + ":")
                                && e.getValue().path("id").asString().equals(i.getArgument(1)))
                    .map(e -> e.getValue().deepCopy())
                    .findFirst()
                    .orElse(null));
    when(store.all(anyString()))
        .thenAnswer(
            i ->
                rows.entrySet().stream()
                    .filter(
                        e ->
                            e.getKey()
                                .startsWith(TenantContext.require() + ":" + i.getArgument(0) + ":"))
                    .map(e -> e.getValue().deepCopy())
                    .toList());
    doAnswer(
            i -> {
              ObjectNode n = i.getArgument(1);
              rows.entrySet().stream()
                  .filter(
                      e ->
                          e.getKey()
                                  .startsWith(
                                      TenantContext.require() + ":" + i.getArgument(0) + ":")
                              && e.getValue().path("id").equals(n.path("id")))
                  .forEach(e -> e.setValue(n.deepCopy()));
              return null;
            })
        .when(store)
        .save(anyString(), any());

    byte[] raw = new byte[32];
    new java.security.SecureRandom().nextBytes(raw);
    secrets = new Secrets(Base64.getEncoder().encodeToString(raw));
    keys = new SigningKeys(store, secrets, clock, Duration.ofSeconds(30));
    String kid = keys.publishNext();
    clock.advance(31);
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
                    false),
                new OAuthClient(
                    "example-service",
                    tenant,
                    Secrets.hash("service-secret"),
                    Set.of(),
                    Set.of("example.read"),
                    Set.of("client_credentials"),
                    false)));
    RequestIdentity requests = mock(RequestIdentity.class);
    when(requests.call(any(), any()))
        .thenAnswer(i -> TenantContext.call(tenant, () -> ((Supplier<?>) i.getArgument(1)).get()));
    controller = new OAuthController(oauth, keys, requests, store, sessions);

    accountId = UUID.randomUUID();
    providerId = UUID.randomUUID();
    TenantContext.call(
        tenant,
        () -> {
          store.insert(
              "account",
              accountId.toString(),
              Json.object(
                  "accountId", accountId.toString(), "status", "active", "memberType", "member"),
              null);
          return null;
        });
  }

  @Test
  void oauthControllerRefreshDoesNotInvokeRequiresNewInsideTransaction() {
    SessionManager.Issued issued =
        TenantContext.call(
            tenant,
            () ->
                sessions.withSigningKey(
                    () ->
                        sessions.create(
                            accountId,
                            providerId,
                            "portal",
                            false,
                            Duration.ofHours(8),
                            Duration.ofHours(2))));
    String refreshToken = Secrets.random();
    TenantContext.call(
        tenant,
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
                clock.instant().plusSeconds(3600)));

    // Expire SigningKeys cache so keys.current() MUST hit store.isolated().
    clock.advance(15);
    nestedIsolatedCalls.set(0);

    MockHttpServletRequest req = new MockHttpServletRequest("POST", "/oauth2/token");
    req.setParameter("grant_type", "refresh_token");
    req.setParameter("client_id", "example-client");
    req.setParameter("refresh_token", refreshToken);
    var response =
        controller.token(
            Map.of(
                "grant_type", "refresh_token",
                "client_id", "example-client",
                "refresh_token", refreshToken),
            req);

    assertEquals(200, response.getStatusCode().value());
    assertTrue(response.getBody().has("access_token"));
    assertTrue(response.getBody().has("refresh_token"));
    assertEquals(
        0,
        nestedIsolatedCalls.get(),
        "OAuthController.token() must prefetch signing key before starting responseTx");
  }

  @Test
  void sessionIntrospectNearExpiryDoesNotInvokeRequiresNewInsideTransaction() {
    SessionManager.Issued issued =
        TenantContext.call(
            tenant,
            () ->
                sessions.withSigningKey(
                    () ->
                        sessions.create(
                            accountId,
                            providerId,
                            "portal",
                            false,
                            Duration.ofHours(8),
                            Duration.ofHours(4))));

    // Move close to access token expiry (within 60s refresh window) and expire SigningKeys cache.
    Instant accessExp = Instant.parse(issued.session().path("accessTokenExpiresAt").asString());
    clock.now = accessExp.minusSeconds(30);
    nestedIsolatedCalls.set(0);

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
    assertFalse(resp.getAccessToken().isBlank());
    assertEquals(
        0,
        nestedIsolatedCalls.get(),
        "SessionManager.introspect() must prefetch signing key before starting store.tx");
  }

  @Test
  void sessionStepUpDoesNotInvokeRequiresNewInsideTransaction() {
    SessionManager.Issued issued =
        TenantContext.call(
            tenant,
            () ->
                sessions.withSigningKey(
                    () ->
                        sessions.create(
                            accountId,
                            providerId,
                            "portal",
                            false,
                            Duration.ofHours(8),
                            Duration.ofHours(2))));

    clock.advance(15);
    nestedIsolatedCalls.set(0);

    TenantContext.call(
        tenant,
        () -> {
          sessions.stepUp(issued.session());
          return null;
        });

    assertEquals(
        0,
        nestedIsolatedCalls.get(),
        "SessionManager.stepUp() must prefetch signing key before starting store.tx");
  }

  @Test
  void signingKeysCachesReadsAndInvalidatesOnRotation() {
    isolatedCalls.set(0);
    var first = keys.current();
    var second = keys.current();
    assertEquals(first.getKeyID(), second.getKeyID());
    assertEquals(1, isolatedCalls.get(), "Second current() within TTL should hit in-memory cache");

    var jwks1 = keys.jwksCached();
    jwks1.put("mutated", true);
    var jwks2 = keys.jwksCached();
    assertFalse(jwks2.has("mutated"), "jwksCached() must return a defensive deep copy");
    assertEquals(2, isolatedCalls.get(), "Second jwksCached() within TTL should hit cache");

    // Public jwks() stays uncached so HTTP max-age is not extended beyond propagation window.
    keys.jwks();
    assertEquals(3, isolatedCalls.get());

    // Advance past 5s cache TTL: next read refreshes from store.
    clock.advance(6);
    keys.current();
    assertEquals(4, isolatedCalls.get());

    // Publish, wait propagation, warm cache with old current key, then activate without advancing
    // clock: cache must invalidate immediately rather than waiting for TTL expiry.
    String nextKid = keys.publishNext();
    clock.advance(31);
    assertEquals(first.getKeyID(), keys.current().getKeyID());
    keys.activate(nextKid);
    assertEquals(nextKid, keys.current().getKeyID());
  }

  @Test
  void missingSigningKeyDoesNotBreakNonIssuingOAuthOrNonRefreshingIntrospect() {
    SessionManager.Issued issued =
        TenantContext.call(
            tenant,
            () ->
                sessions.withSigningKey(
                    () ->
                        sessions.create(
                            accountId,
                            providerId,
                            "portal",
                            false,
                            Duration.ofHours(8),
                            Duration.ofHours(4))));

    // Remove all signing keys and expire cache.
    rows.entrySet().removeIf(e -> e.getKey().contains(":signing_key:"));
    clock.advance(10);
    nestedIsolatedCalls.set(0);

    // Registered confidential non-standard client with wrong secret goes through controller
    // prefetch and must still get invalid_client (401), not 503.
    MockHttpServletRequest req = new MockHttpServletRequest("POST", "/oauth2/token");
    req.setParameter("grant_type", "client_credentials");
    req.setParameter("client_id", "example-service");
    req.setParameter("client_secret", "wrong-secret");
    var invalidResp =
        controller.token(
            Map.of(
                "grant_type", "client_credentials",
                "client_id", "example-service",
                "client_secret", "wrong-secret"),
            req);
    assertEquals(401, invalidResp.getStatusCode().value());
    assertEquals("invalid_client", invalidResp.getBody().path("error").asString());

    // Non-expiring session introspect does not need to sign and must stay active.
    var introspect =
        TenantContext.call(
            tenant,
            () ->
                sessions.introspect(
                    IntrospectSessionRequest.newBuilder()
                        .setSessionToken(issued.cookie())
                        .setAudience(SessionAudience.SESSION_AUDIENCE_PORTAL)
                        .build()));
    assertTrue(introspect.getActive());
    assertEquals(0, nestedIsolatedCalls.get());
  }

  @Test
  void nestedTokenServicesDoNotShareSigningKeyAcrossInstances() {
    IamStore otherStore = mock(IamStore.class);
    Map<String, ObjectNode> otherRows = new LinkedHashMap<>();
    when(otherStore.isolated(any(), any()))
        .thenAnswer(
            i ->
                TenantContext.call(i.getArgument(0), () -> ((Supplier<?>) i.getArgument(1)).get()));
    when(otherStore.insert(anyString(), anyString(), any(), nullable(Instant.class)))
        .thenAnswer(
            i -> {
              ObjectNode n = ((ObjectNode) i.getArgument(2)).deepCopy();
              n.put("id", UuidV7.next().toString());
              otherRows.put(
                  TenantContext.require() + ":" + i.getArgument(0) + ":" + i.getArgument(1), n);
              return n.deepCopy();
            });
    when(otherStore.get(anyString(), anyString(), anyBoolean()))
        .thenAnswer(
            i -> {
              ObjectNode n =
                  otherRows.get(
                      TenantContext.require() + ":" + i.getArgument(0) + ":" + i.getArgument(1));
              return n == null ? null : n.deepCopy();
            });
    when(otherStore.all(anyString()))
        .thenAnswer(
            i ->
                otherRows.entrySet().stream()
                    .filter(
                        e ->
                            e.getKey()
                                .startsWith(TenantContext.require() + ":" + i.getArgument(0) + ":"))
                    .map(e -> e.getValue().deepCopy())
                    .toList());
    doAnswer(
            i -> {
              ObjectNode n = i.getArgument(1);
              otherRows.entrySet().stream()
                  .filter(e -> e.getValue().path("id").equals(n.path("id")))
                  .forEach(e -> e.setValue(n.deepCopy()));
              return null;
            })
        .when(otherStore)
        .save(anyString(), any());

    SigningKeys otherKeys = new SigningKeys(otherStore, secrets, clock, Duration.ofSeconds(30));
    String otherKid = otherKeys.publishNext();
    clock.advance(31);
    otherKeys.activate(otherKid);
    TokenService otherTokens =
        new TokenService(
            otherKeys,
            schemas,
            (t, s, c) -> Set.of("workspace.read"),
            clock,
            "https://other.example.com",
            Map.of(),
            List.of());

    String innerJwt =
        TokenService.withSigningKey(
            tokens,
            () ->
                TokenService.withSigningKey(
                    otherTokens,
                    () ->
                        otherTokens.access(
                            tenant,
                            accountId.toString(),
                            "auriga",
                            "service_account",
                            "service",
                            null,
                            null,
                            null,
                            null,
                            "workspace.read")));
    assertDoesNotThrow(
        () -> {
          var parsed = com.nimbusds.jwt.SignedJWT.parse(innerJwt);
          assertEquals(otherKid, parsed.getHeader().getKeyID());
          assertNotEquals(keys.current().getKeyID(), parsed.getHeader().getKeyID());
        });
  }

  @Test
  void unstubbedMockTokenServiceExecutesWorkOnlyOnceWhenCallbackThrows() {
    TokenService mockTokens = mock(TokenService.class);
    AtomicInteger invocations = new AtomicInteger(0);
    IllegalStateException thrown =
        assertThrows(
            IllegalStateException.class,
            () ->
                TokenService.withSigningKey(
                    mockTokens,
                    () -> {
                      invocations.incrementAndGet();
                      throw new IllegalStateException("boom");
                    }));
    assertEquals("boom", thrown.getMessage());
    assertEquals(1, invocations.get(), "Callback must not be executed twice on exception");
  }

  @Test
  void staleLoadCannotOverwriteCacheAfterConcurrentActivation() throws Exception {
    String oldKid = keys.current().getKeyID();
    String nextKid = keys.publishNext();
    clock.advance(31);

    // Expire cache so the next current() call must load from store.isolated().
    clock.advance(10);

    var loadEntered = new java.util.concurrent.CountDownLatch(1);
    var releaseLoad = new java.util.concurrent.CountDownLatch(1);
    var interceptNextLoad = new AtomicBoolean(true);

    doAnswer(
            i -> {
              isolatedCalls.incrementAndGet();
              if (txActive.get()) nestedIsolatedCalls.incrementAndGet();
              Object result =
                  TenantContext.call(
                      i.getArgument(0), () -> ((Supplier<?>) i.getArgument(1)).get());
              if (interceptNextLoad.compareAndSet(true, false)) {
                loadEntered.countDown();
                try {
                  assertTrue(releaseLoad.await(5, java.util.concurrent.TimeUnit.SECONDS));
                } catch (InterruptedException e) {
                  Thread.currentThread().interrupt();
                }
              }
              return result;
            })
        .when(store)
        .isolated(any(), any());

    var executor = java.util.concurrent.Executors.newSingleThreadExecutor();
    try {
      var staleFuture = executor.submit(() -> keys.current().getKeyID());
      assertTrue(loadEntered.await(5, java.util.concurrent.TimeUnit.SECONDS));

      // Activate nextKid while stale loader is paused right before CAS write-back.
      keys.activate(nextKid);
      releaseLoad.countDown();

      assertEquals(oldKid, staleFuture.get(5, java.util.concurrent.TimeUnit.SECONDS));
      // Subsequent read must NOT see the stale key written back into cache.
      assertEquals(nextKid, keys.current().getKeyID());
    } finally {
      executor.shutdownNow();
    }
  }
}
