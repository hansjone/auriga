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
                                .startsWith(
                                    TenantContext.require() + ":" + i.getArgument(0) + ":"))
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
              Json.object("accountId", accountId.toString(), "status", "active", "memberType", "member"),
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

    var jwks1 = keys.jwks();
    var jwks2 = keys.jwks();
    assertEquals(jwks1, jwks2);
    assertEquals(2, isolatedCalls.get(), "Second jwks() within TTL should hit in-memory cache");

    // Advance past 10s cache TTL: next read refreshes from store.
    clock.advance(11);
    keys.current();
    assertEquals(3, isolatedCalls.get());

    // Publish and activate a new key: cache must invalidate immediately.
    String nextKid = keys.publishNext();
    clock.advance(31);
    keys.activate(nextKid);
    assertEquals(nextKid, keys.current().getKeyID());
  }
}
