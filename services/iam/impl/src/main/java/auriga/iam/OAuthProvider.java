package auriga.iam;

import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.time.*;
import java.util.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** OAuth grants share IAM sessions, revocation, and tenant RLS; all secrets are hashed at rest. */
public final class OAuthProvider {
  public static final String DEVICE = "urn:ietf:params:oauth:grant-type:device_code";
  private final IamStore store;
  private final SessionManager sessions;
  private final TokenService tokens;
  private final Clock clock;
  private final Map<String, OAuthClient> clients;
  private final DeviceAiResource deviceAi;
  private final StandardDevices standardDevices;
  private final DeviceAccessAuthority deviceAuthority;

  StandardDevices standardDevices() {
    return standardDevices;
  }

  DeviceAccessAuthority deviceAuthority() {
    return deviceAuthority;
  }

  boolean standardToken(Map<String, String> input) {
    OAuthClient registered = client(input.get("client_id"));
    if (!StandardDevices.client(registered)) return false;
    if (DEVICE.equals(input.get("grant_type"))) return true;
    if (!"refresh_token".equals(input.get("grant_type"))) return false;
    if (!registered.grants().contains("authorization_code")) return true;
    String raw = input.getOrDefault("refresh_token", "");
    if (raw == null || raw.isEmpty() || raw.length() > 16384) return true;
    var grant = store.tx(() -> store.get("oauth_grant", Secrets.hash(raw), false));
    // A mixed public client may also hold browser authorization-code refresh grants. Only those
    // untyped, non-device lineages retain the browser path; historical device modes never upgrade.
    return grant == null
        || !"refresh".equals(grant.path("kind").asString())
        || grant.has("deviceId")
        || grant.has("authorizationMode");
  }

  public OAuthProvider(
      IamStore store,
      SessionManager sessions,
      TokenService tokens,
      Clock clock,
      Collection<OAuthClient> clients) {
    this(
        store,
        sessions,
        tokens,
        clock,
        clients,
        request -> {
          throw new auriga.common.error.AurigaException(
              auriga.common.error.CommonErrors.UNAVAILABLE);
        });
  }

  public OAuthProvider(
      IamStore store,
      SessionManager sessions,
      TokenService tokens,
      Clock clock,
      Collection<OAuthClient> clients,
      auriga.iam.api.EffectivePermissionsProvider authorization) {
    this.store = store;
    this.sessions = sessions;
    this.tokens = tokens;
    this.clock = clock;
    this.deviceAuthority = new DeviceAccessAuthority(store, sessions, tokens);
    this.deviceAi = new DeviceAiResource(deviceAuthority, tokens, authorization);
    Map<String, OAuthClient> registered = new HashMap<>();
    for (var client : clients)
      if (registered.putIfAbsent(client.id(), client) != null)
        throw new IllegalArgumentException("Duplicate OAuth client");
    this.clients = Map.copyOf(registered);
    this.standardDevices =
        new StandardDevices(store, sessions, tokens, clock, this.clients, authorization);
    deviceAuthority.standardDevices(standardDevices);
  }

  public ObjectNode metadata() {
    String issuer = tokens.requestIssuer();
    String base = issuer;
    return Json.object(
        "issuer",
        issuer,
        "authorization_endpoint",
        base + "/oauth2/authorize",
        "token_endpoint",
        base + "/oauth2/token",
        "revocation_endpoint",
        base + "/oauth2/revoke",
        "jwks_uri",
        base + "/oauth2/jwks",
        "userinfo_endpoint",
        base + "/userinfo",
        "device_authorization_endpoint",
        base + "/oauth2/device_authorization",
        "response_types_supported",
        List.of("code"),
        "grant_types_supported",
        List.of("authorization_code", "refresh_token", "client_credentials", DEVICE),
        "code_challenge_methods_supported",
        List.of("S256"),
        "subject_types_supported",
        List.of("public"),
        "id_token_signing_alg_values_supported",
        List.of("ES256"),
        "token_endpoint_auth_methods_supported",
        List.of("client_secret_basic", "client_secret_post", "none"),
        "scopes_supported",
        List.of("openid", "profile", "email", "offline_access", "auriga.connect"));
  }

  private OAuthClient client(String id) {
    OAuthClient c = id == null ? null : clients.get(id);
    IamError.require(
        c != null && c.tenant().equals(TenantContext.require()), "invalid_client", 401);
    return c;
  }

  void validateNativeClient(JsonNode request) {
    IamError.require(
        client(request.path("clientId").asString()).nativeConnect(), "invalid_client", 401);
  }

  ObjectNode beginNative(ObjectNode tx, JsonNode request) {
    OAuthClient c = client(request.path("clientId").asString());
    IamError.require(c.nativeConnect(), "invalid_client", 401);
    String raw = Secrets.random();
    ObjectNode grant =
        Json.object(
            "kind",
            "device",
            "authorizationMode",
            "native_tx",
            "clientId",
            c.id(),
            "nativeTxId",
            tx.path("id").asString(),
            "challenge",
            request.path("codeChallenge").asString(),
            "deviceName",
            request.path("deviceName").asString("DSH"),
            "scope",
            "auriga.connect",
            "status",
            "pending",
            "used",
            false,
            "interval",
            5,
            "nextPoll",
            clock.instant().toString(),
            "expiresAt",
            tx.path("expiresAt").asString());
    for (String field : List.of("bindingHash", "tenantId", "origin", "audience", "providerId"))
      grant.set(field, tx.path(field).deepCopy());
    store.insert(
        "oauth_grant", Secrets.hash(raw), grant, Instant.parse(grant.path("expiresAt").asString()));
    tx.put("nativeGrantHash", Secrets.hash(raw));
    tx.set("nativeConnect", request.deepCopy());
    tx.put("nativeStartedAt", clock.instant().toString());
    store.save("login_tx", tx);
    return Json.object(
        "deviceCode", raw, "expiresAt", grant.path("expiresAt").asString(), "interval", 5);
  }

  private boolean nativeBinding(ObjectNode tx, ObjectNode grant) {
    if (tx == null
        || grant == null
        || !grant.path("authorizationMode").asString().equals("native_tx")
        || !grant.path("nativeTxId").asString().equals(tx.path("id").asString())
        || tx.path("replaced").asBoolean()
        || !tx.path("audience").asString().equals("portal")
        || !grant.path("scope").asString().equals("auriga.connect")
        || !grant.path("clientId").equals(tx.path("nativeConnect").path("clientId"))
        || !grant.path("challenge").equals(tx.path("nativeConnect").path("codeChallenge")))
      return false;
    for (String field : List.of("bindingHash", "tenantId", "origin", "audience", "providerId"))
      if (!tx.path(field).equals(grant.path(field))) return false;
    return TenantContext.require().toString().equals(grant.path("tenantId").asString());
  }

  void approveNative(ObjectNode tx, ObjectNode session) {
    ObjectNode grant = store.get("oauth_grant", tx.path("nativeGrantHash").asString(), true);
    IamError.require(
        nativeBinding(tx, grant)
            && !grant.path("used").asBoolean()
            && grant.path("status").asString().equals("pending")
            && clock.instant().isBefore(Instant.parse(grant.path("expiresAt").asString()))
            && client(grant.path("clientId").asString()).nativeConnect()
            && (session.path("mfa").asBoolean()
                    && session.has("stepUpAt")
                    && !Instant.parse(session.path("stepUpAt").asString())
                        .isBefore(Instant.parse(tx.path("nativeStartedAt").asString()))
                    && !Instant.parse(session.path("stepUpAt").asString())
                        .isBefore(clock.instant().minusSeconds(600))
                || tx.path("uacVerified").asBoolean()
                    && tx.has("uacCredential")
                    && session.has("uacSessionBinding")
                    && session.path("providerId").equals(tx.path("providerId"))
                    && !Instant.parse(session.path("authTime").asString())
                        .isBefore(Instant.parse(tx.path("nativeStartedAt").asString()))),
        "invalid_grant",
        400);
    if (session.has("uacSessionBinding"))
      grant.set("uacSessionBinding", session.path("uacSessionBinding"));
    grant.put("status", "approved");
    grant.put("sessionId", session.path("sessionId").asString());
    grant.put("accountId", session.path("accountId").asString());
    tx.put("nativeSessionId", session.path("sessionId").asString());
    tx.put("nativeAccountId", session.path("accountId").asString());
    store.save("oauth_grant", grant);
  }

  void cancelNative(ObjectNode tx) {
    if (!tx.has("nativeGrantHash")) return;
    ObjectNode grant = store.get("oauth_grant", tx.path("nativeGrantHash").asString(), true);
    if (grant != null && !grant.path("used").asBoolean()) {
      grant.put("status", "denied");
      store.save("oauth_grant", grant);
    }
  }

  private boolean authenticated(OAuthClient c, String secret) {
    return c.secretHash() == null || c.secretHash().isEmpty()
        ? secret == null || secret.isEmpty()
        : secret != null && Secrets.same(c.secretHash(), Secrets.hash(secret));
  }

  private static Set<String> scopes(String scope) {
    return scope == null || scope.isBlank()
        ? Set.of()
        : new HashSet<>(List.of(scope.trim().split(" +")));
  }

  public String authorize(Map<String, String> input, String cookie, String audience) {
    return store.tx(
        () -> {
          OAuthClient c = client(input.get("client_id"));
          IamError.require(
              c.grants().contains("authorization_code")
                  && "code".equals(input.get("response_type")),
              "unsupported_response_type",
              400);
          String redirect = input.get("redirect_uri");
          IamError.require(c.redirectUris().contains(redirect), "invalid_redirect_uri", 400);
          IamError.require(
              "S256".equals(input.get("code_challenge_method"))
                  && input.getOrDefault("code_challenge", "").matches("[A-Za-z0-9_-]{43}"),
              "invalid_pkce",
              400);
          IamError.require(
              c.scopes().containsAll(scopes(input.get("scope"))), "invalid_scope", 400);
          ObjectNode session = sessions.activeByCookie(cookie, audience);
          IamError.require(session != null, "login_required", 401);
          // This endpoint is the registered first-party consent boundary. Third-party consent is
          // explicit.
          // Only the CSRF-checked POST consent handler may call this method.
          String code = Secrets.random();
          store.insert(
              "oauth_grant",
              Secrets.hash(code),
              Json.object(
                  "kind",
                  "code",
                  "clientId",
                  c.id(),
                  "sessionId",
                  session.path("sessionId").asString(),
                  "redirectUri",
                  redirect,
                  "challenge",
                  input.get("code_challenge"),
                  "nonce",
                  input.getOrDefault("nonce", ""),
                  "scope",
                  input.getOrDefault("scope", ""),
                  "expiresAt",
                  clock.instant().plusSeconds(60).toString(),
                  "used",
                  false),
              clock.instant().plusSeconds(60));
          if (session.has("uacSessionBinding")) {
            ObjectNode bound = store.get("oauth_grant", Secrets.hash(code), true);
            bound.set("uacSessionBinding", session.path("uacSessionBinding"));
            store.save("oauth_grant", bound);
          }
          return redirect
              + (redirect.contains("?") ? "&" : "?")
              + "code="
              + encode(code)
              + (input.containsKey("state") ? "&state=" + encode(input.get("state")) : "");
        });
  }

  public static String challenge(String verifier) {
    try {
      return Base64.getUrlEncoder()
          .withoutPadding()
          .encodeToString(
              MessageDigest.getInstance("SHA-256")
                  .digest(verifier.getBytes(StandardCharsets.US_ASCII)));
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException(e);
    }
  }

  private static String encode(String value) {
    return java.net.URLEncoder.encode(value, StandardCharsets.UTF_8);
  }

  public ObjectNode token(Map<String, String> input) {
    OAuthClient registered = client(input.get("client_id"));
    if (standardToken(input)) {
      if (input.containsKey("client_secret")) return error("invalid_client");
      if (input.containsKey("audience")) return error("invalid_target");
      return standardDevices.token(registered, input);
    }
    java.util.function.Supplier<ObjectNode> exchange =
        () ->
            store.tx(
                () -> {
                  OAuthClient c = client(input.get("client_id"));
                  if (!authenticated(c, input.get("client_secret"))) return error("invalid_client");
                  String type = input.getOrDefault("grant_type", "");
                  if (!c.grants().contains(type)) return error("unauthorized_client");
                  if (input.containsKey("audience")
                      || input.containsKey("resource")
                          && (!type.equals("refresh_token")
                              || !c.nativeConnect()
                              || !DeviceAiResource.RESOURCE.equals(input.get("resource"))))
                    return error("invalid_target");
                  return switch (type) {
                    case "authorization_code" -> exchangeCode(c, input);
                    case "refresh_token" -> refresh(c, input);
                    case "client_credentials" -> credentials(c, input);
                    case DEVICE -> exchangeDevice(c, input);
                    default -> error("unsupported_grant_type");
                  };
                });
    return org.springframework.transaction.support.TransactionSynchronizationManager
            .isActualTransactionActive()
        ? exchange.get()
        : TokenService.withSigningKey(tokens, exchange);
  }

  private ObjectNode exchangeCode(OAuthClient c, Map<String, String> input) {
    ObjectNode grant = store.get("oauth_grant", Secrets.hash(input.getOrDefault("code", "")), true);
    if (!valid(grant, c, "code")) return error("invalid_grant");
    grant.put("used", true);
    store.save("oauth_grant", grant);
    String verifier = input.getOrDefault("code_verifier", "");
    if (!verifier.matches("[A-Za-z0-9._~-]{43,128}")
        || !Secrets.same(challenge(verifier), grant.path("challenge").asString())
        || !grant.path("redirectUri").asString().equals(input.get("redirect_uri")))
      return error("invalid_grant");
    ObjectNode session = sessions.activeById(grant.path("sessionId").asString());
    if (session == null) return error("invalid_grant");
    return userTokens(c, grant, session, true);
  }

  private boolean valid(ObjectNode grant, OAuthClient c, String kind) {
    return grant != null
        && !grant.path("revoked").asBoolean()
        && grant.path("kind").asString().equals(kind)
        && !grant.path("used").asBoolean()
        && grant.path("clientId").asString().equals(c.id())
        && clock.instant().isBefore(Instant.parse(grant.path("expiresAt").asString()));
  }

  private ObjectNode credentials(OAuthClient c, Map<String, String> input) {
    if (c.secretHash() == null || c.secretHash().isBlank()) return error("invalid_client");
    String scope = input.getOrDefault("scope", "");
    if (!c.scopes().containsAll(scopes(scope))) return error("invalid_scope");
    return Json.object(
        "access_token",
        tokens.access(
            c.tenant(),
            c.id(),
            c.audience(),
            "service_account",
            "service",
            null,
            null,
            null,
            null,
            scope),
        "token_type",
        "Bearer",
        "expires_in",
        TokenService.ACCESS_TTL_SECONDS,
        "scope",
        scope);
  }

  private ObjectNode refresh(OAuthClient c, Map<String, String> input) {
    boolean ai = input.containsKey("resource");
    ObjectNode grant =
        store.get("oauth_grant", Secrets.hash(input.getOrDefault("refresh_token", "")), true);
    if (grant == null
        || !"refresh".equals(grant.path("kind").asString())
        || StandardDevices.MODE.equals(grant.path("authorizationMode").asString()))
      return error("invalid_grant");
    boolean nativeGrant = "native_tx".equals(grant.path("authorizationMode").asString());
    if (ai && !nativeGrant) return error("invalid_grant");
    if (nativeGrant) {
      if (!Set.of("grant_type", "client_id", "client_secret", "refresh_token", "scope", "resource")
          .containsAll(input.keySet())) return error("invalid_request");
      // Even a previously rotated native token must first respect device revocation.
      // Lock order remains refresh grant -> session -> device; never revoke a
      // backing session as a side effect of replay after explicit device logout.
      if (!grant.path("clientId").asString().equals(c.id()) || !c.nativeConnect())
        return error("invalid_grant");
      ObjectNode backing = sessions.activeById(grant.path("sessionId").asString());
      if (backing == null) {
        if (grant.has("deviceId")) {
          ObjectNode suspended =
              suspendedDeviceSession(
                  grant.path("deviceId").asString(),
                  grant,
                  null,
                  c.id(),
                  grant.path("sessionId").asString());
          if (suspended != null) {
            if (grant.path("used").asBoolean()) sessions.revokeOne(suspended, "security");
            else if (valid(grant, c, "refresh")
                && "auriga.connect".equals(grant.path("scope").asString()))
              throw new AurigaException(CommonErrors.UNAVAILABLE);
          }
        }
        return error("invalid_grant");
      }
      ObjectNode device = store.get("device", grant.path("deviceId").asString(), true);
      if (device == null
          || device.path("revoked").asBoolean()
          || !device.path("clientId").asString().equals(c.id())
          || !device.path("sessionId").asString().equals(backing.path("sessionId").asString())
          || !device.path("accountId").asString().equals(backing.path("accountId").asString()))
        return error("invalid_grant");
    }
    if (grant.path("used").asBoolean() && grant.path("clientId").asString().equals(c.id())) {
      ObjectNode session = sessions.activeById(grant.path("sessionId").asString());
      if (session != null) sessions.revokeOne(session, "security");
      return error("invalid_grant");
    }
    if (!valid(grant, c, "refresh")) return error("invalid_grant");
    ObjectNode session = sessions.activeById(grant.path("sessionId").asString());
    if (session == null || !UacSessions.boundTo(grant, session)) return error("invalid_grant");
    if (grant.has("deviceId")) {
      ObjectNode device = store.get("device", grant.path("deviceId").asString(), true);
      if (device == null
          || device.path("revoked").asBoolean()
          || !UacSessions.boundTo(device, session)) return error("invalid_grant");
      if (grant.path("authorizationMode").asString().equals("native_tx")) {
        if (!c.nativeConnect()
            || !device.path("authorizationMode").asString().equals("native_tx")
            || !device.path("sessionId").asString().equals(session.path("sessionId").asString())
            || !device.path("accountId").asString().equals(session.path("accountId").asString())
            || !device.path("clientId").asString().equals(c.id())
            || !grant.path("scope").asString().equals("auriga.connect"))
          return error("invalid_grant");
      }
    }
    if (input.containsKey("scope")
        && !scopes(grant.path("scope").asString()).containsAll(scopes(input.get("scope"))))
      return error("invalid_scope");
    TokenService.IssuedToken issued = null;
    if (grant.path("authorizationMode").asString().equals("native_tx")) {
      if (input.containsKey("scope") && !input.get("scope").equals("auriga.connect"))
        return error("invalid_scope");
      if (ai) {
        if (!grant.has("deviceId")) return error("invalid_grant");
        issued = deviceAi.issue(c, grant, session);
        if (issued == null) return error("invalid_grant");
      } else {
        session = sessions.touchNativeSession(session.path("sessionId").asString());
        if (session == null) return error("invalid_grant");
      }
    }
    grant.put("used", true);
    store.save("oauth_grant", grant);
    if (input.containsKey("scope")) grant.put("scope", input.get("scope"));
    return userTokens(c, grant, session, true, issued);
  }

  private ObjectNode userTokens(
      OAuthClient c, ObjectNode grant, ObjectNode session, boolean issueRefresh) {
    return userTokens(c, grant, session, issueRefresh, null);
  }

  private ObjectNode userTokens(
      OAuthClient c,
      ObjectNode grant,
      ObjectNode session,
      boolean issueRefresh,
      TokenService.IssuedToken issued) {
    boolean device = grant.has("deviceId");
    if (!UacSessions.boundTo(grant, session)) return error("invalid_grant");
    String scope = grant.path("scope").asString();
    Instant absolute = Instant.parse(session.path("expiresAt").asString());
    Instant idle = Instant.parse(session.path("idleExpiresAt").asString());
    Instant notAfter = idle.isBefore(absolute) ? idle : absolute;
    if (issued == null) {
      issued =
          tokens.issueAccess(
              c.tenant(),
              session.path("accountId").asString(),
              c.audience(),
              device ? "device" : "user",
              device ? "device" : session.path("audience").asString(),
              device ? null : UUID.fromString(session.path("sessionId").asString()),
              device ? UUID.fromString(grant.path("deviceId").asString()) : null,
              Instant.parse(session.path("authTime").asString()),
              session.has("stepUpAt") ? Instant.parse(session.path("stepUpAt").asString()) : null,
              scope,
              session.path("memberType").asString("member"),
              device ? session.get("uacSessionBinding") : null,
              notAfter);
    }
    String accessToken;
    long expiresIn;
    if (issued != null) {
      accessToken = issued.accessToken();
      expiresIn = issued.expiresAt().getEpochSecond() - clock.instant().getEpochSecond();
    } else {
      // Test TokenService mocks leave issueAccess unstubbed.
      accessToken =
          tokens.access(
              c.tenant(),
              session.path("accountId").asString(),
              c.audience(),
              device ? "device" : "user",
              device ? "device" : session.path("audience").asString(),
              device ? null : UUID.fromString(session.path("sessionId").asString()),
              device ? UUID.fromString(grant.path("deviceId").asString()) : null,
              Instant.parse(session.path("authTime").asString()),
              session.has("stepUpAt") ? Instant.parse(session.path("stepUpAt").asString()) : null,
              scope,
              session.path("memberType").asString("member"),
              device ? session.get("uacSessionBinding") : null);
      expiresIn =
          Math.min(
              TokenService.ACCESS_TTL_SECONDS,
              Math.max(0, notAfter.getEpochSecond() - clock.instant().getEpochSecond()));
    }
    ObjectNode response =
        Json.object(
            "access_token",
            accessToken,
            "token_type",
            "Bearer",
            "expires_in",
            expiresIn,
            "scope",
            scope);
    if (scopes(scope).contains("openid") && !device)
      response.put("id_token", tokens.idToken(session, c.id(), grant.path("nonce").asString("")));
    if (issueRefresh
        && c.grants().contains("refresh_token")
        && (device || scopes(scope).contains("offline_access"))) {
      String refresh = Secrets.random();
      ObjectNode next =
          Json.object(
              "kind",
              "refresh",
              "clientId",
              c.id(),
              "sessionId",
              session.path("sessionId").asString(),
              "scope",
              scope,
              "expiresAt",
              session.path("expiresAt").asString(),
              "used",
              false);
      if (device) next.put("deviceId", grant.path("deviceId").asString());
      if (session.has("uacSessionBinding"))
        next.set("uacSessionBinding", session.path("uacSessionBinding"));
      if (grant.path("authorizationMode").asString().equals("native_tx"))
        next.put("authorizationMode", "native_tx");
      store.insert(
          "oauth_grant",
          Secrets.hash(refresh),
          next,
          Instant.parse(next.path("expiresAt").asString()));
      response.put("refresh_token", refresh);
    }
    return response;
  }

  public ObjectNode deviceAuthorization(Map<String, String> input) {
    return deviceAuthorization(input, "");
  }

  ObjectNode deviceAuthorization(Map<String, String> input, String clientIp) {
    OAuthClient c = client(input.get("client_id"));
    IamError.require(
        authenticated(c, input.get("client_secret"))
            && c.grants().contains(DEVICE)
            && !c.nativeConnect(),
        "invalid_client",
        401);
    String scope = input.getOrDefault("scope", "auriga.connect");
    IamError.require(
        c.scopes().containsAll(scopes(scope))
            && (StandardDevices.client(c)
                ? scopes(scope).contains("auriga.connect")
                : scopes(scope).equals(Set.of("auriga.connect"))),
        "invalid_scope",
        400);
    store.limit("device-client:" + c.id(), clock.instant(), 10);
    return store.tx(
        () -> {
          String code = Secrets.random(), alphabet = "BCDFGHJKLMNPQRSTVWXZ";
          SecureRandom random = new SecureRandom();
          StringBuilder u = new StringBuilder();
          for (int i = 0; i < 8; i++) u.append(alphabet.charAt(random.nextInt(alphabet.length())));
          String user = u.substring(0, 4) + "-" + u.substring(4);
          store.insert(
              "oauth_grant",
              Secrets.hash(code),
              Json.object(
                  "kind",
                  "device",
                  "authorizationMode",
                  StandardDevices.client(c) ? StandardDevices.MODE : "manual",
                  "clientId",
                  c.id(),
                  "userCode",
                  user,
                  "requestIp",
                  clientIp,
                  "scope",
                  scope,
                  "status",
                  "pending",
                  "used",
                  false,
                  "interval",
                  5,
                  "nextPoll",
                  clock.instant().toString(),
                  "expiresAt",
                  clock.instant().plusSeconds(300).toString()),
              clock.instant().plusSeconds(300));
          return Json.object(
              "device_code",
              code,
              "user_code",
              user,
              "verification_uri",
              auriga.common.web.LinkOrigins.currentOr(tokens.issuer()) + "/device",
              "verification_uri_complete",
              auriga.common.web.LinkOrigins.currentOr(tokens.issuer())
                  + "/device?user_code="
                  + user,
              "expires_in",
              300,
              "interval",
              5);
        });
  }

  private ObjectNode pendingDevice(String userCode) {
    IamError.require(
        userCode.matches("[BCDFGHJKLMNPQRSTVWXZ]{4}-?[BCDFGHJKLMNPQRSTVWXZ]{4}"), "not_found", 404);
    var grants = store.pendingDeviceCode(userCode.replace("-", ""), clock.instant());
    IamError.require(grants.size() == 1, "not_found", 404);
    return grants.getFirst();
  }

  ObjectNode deviceRequest(String userCode, String sessionId) {
    store.limit("device-preview:" + sessionId, clock.instant(), 30);
    return store.tx(
        () -> {
          var session = sessions.activeById(sessionId);
          IamError.require(
              session != null && "portal".equals(session.path("audience").asString()),
              "unauthenticated",
              401);
          var grant = pendingDevice(userCode);
          var client = grant.path("clientId").asString();
          return Json.object(
              "userCode", grant.path("userCode"),
              "clientId", client,
              "clientName", Json.object("en", client, "zh-CN", client),
              "scopes", StandardDevices.scopes(grant.path("scope").asString("")),
              "device", Json.object("ip", grant.path("requestIp").asString("—")),
              "expiresAt", grant.path("expiresAt"));
        });
  }

  public void decideDevice(String userCode, String sessionId, boolean approved) {
    store.limit("device-user-code", clock.instant(), 30);
    store.tx(
        () -> {
          store.lock("device:" + userCode.replace("-", ""));
          ObjectNode grant = pendingDevice(userCode);
          ObjectNode session = sessions.activeById(sessionId);
          IamError.require(session != null, "unauthenticated", 401);
          grant = store.byId("oauth_grant", grant.path("id").asString(), true);
          IamError.require(
              grant.path("status").asString().equals("pending")
                  && !grant.path("used").asBoolean()
                  && !grant.path("revoked").asBoolean()
                  && clock.instant().isBefore(Instant.parse(grant.path("expiresAt").asString())),
              "device_expired",
              409);
          if (StandardDevices.MODE.equals(grant.path("authorizationMode").asString())) {
            IamError.require(
                "portal".equals(session.path("audience").asString()), "invalid_grant", 400);
            // The optional UAC navigation proof selects a browser sign-in route.
            // Approval binds the actual portal account, including team-account fallback.
            grant.set("accountId", session.path("accountId"));
            grant.set("providerId", session.path("providerId"));
          }
          grant.put("status", approved ? "approved" : "denied");
          grant.put("sessionId", sessionId);
          if (approved && session.has("uacSessionBinding"))
            grant.set("uacSessionBinding", session.path("uacSessionBinding"));
          store.save("oauth_grant", grant);
          return null;
        });
  }

  private ObjectNode exchangeDevice(OAuthClient c, Map<String, String> input) {
    String lookup = Secrets.hash(input.getOrDefault("device_code", ""));
    ObjectNode preflight = store.get("oauth_grant", lookup, false);
    if (preflight != null
        && StandardDevices.MODE.equals(preflight.path("authorizationMode").asString()))
      return error("invalid_grant");
    ObjectNode tx = null;
    if (preflight != null && preflight.path("authorizationMode").asString().equals("native_tx")) {
      // Native finish/cancel/replacement always lock login_tx before its grant.
      tx = store.get("login_tx", preflight.path("nativeTxId").asString(), true);
    }
    ObjectNode grant = store.get("oauth_grant", lookup, true);
    if (grant == null
        || !grant.path("clientId").asString().equals(c.id())
        || !grant.path("kind").asString().equals("device")
        || grant.path("revoked").asBoolean()
        || grant.path("used").asBoolean()) return error("invalid_grant");
    boolean nativeTx = grant.path("authorizationMode").asString().equals("native_tx");
    if (nativeTx) {
      String verifier = input.getOrDefault("code_verifier", "");
      if (!c.nativeConnect()
          || !nativeBinding(tx, grant)
          || !Set.of("grant_type", "client_id", "client_secret", "device_code", "code_verifier")
              .containsAll(input.keySet())
          || !verifier.matches("[A-Za-z0-9._~-]{43,128}")
          || !Secrets.same(challenge(verifier), grant.path("challenge").asString()))
        return error("invalid_grant");
    }
    if (!clock.instant().isBefore(Instant.parse(grant.path("expiresAt").asString())))
      return error("expired_token");
    if (clock.instant().isBefore(Instant.parse(grant.path("nextPoll").asString()))) {
      grant.put("interval", grant.path("interval").asInt() + 5);
      grant.put("nextPoll", clock.instant().plusSeconds(grant.path("interval").asInt()).toString());
      store.save("oauth_grant", grant);
      return error("slow_down");
    }
    grant.put("nextPoll", clock.instant().plusSeconds(grant.path("interval").asInt()).toString());
    store.save("oauth_grant", grant);
    if (grant.path("status").asString().equals("pending")) return error("authorization_pending");
    if (grant.path("status").asString().equals("denied")) return error("access_denied");
    ObjectNode session = sessions.activeById(grant.path("sessionId").asString());
    if (session == null || !UacSessions.boundTo(grant, session)) return error("invalid_grant");
    if (nativeTx
        && (!tx.path("status").asString().equals("completed")
            || !tx.path("nativeAccountId").equals(session.path("accountId"))
            || !tx.path("nativeSessionId").equals(session.path("sessionId"))
            || !grant.path("accountId").equals(session.path("accountId"))
            || !session.path("audience").asString().equals("portal")))
      return error("invalid_grant");
    String id = auriga.common.persistence.UuidV7.next().toString();
    store.insert(
        "device",
        id,
        Json.object(
            "deviceId",
            id,
            "accountId",
            session.path("accountId").asString(),
            "name",
            nativeTx ? grant.path("deviceName").asString("DSH") : "Device",
            "kind",
            "dsh_connect",
            "revoked",
            false,
            "sessionId",
            session.path("sessionId").asString(),
            "clientId",
            c.id(),
            "providerId",
            session.path("providerId").asString(),
            "scope",
            grant.path("scope").asString(),
            "authorizationMode",
            nativeTx ? "native_tx" : "manual",
            "createdAt",
            clock.instant().toString()),
        null);
    grant.put("deviceId", id);
    if (session.has("uacSessionBinding")) {
      ObjectNode deviceRow = store.get("device", id, true);
      deviceRow.set("uacSessionBinding", session.path("uacSessionBinding"));
      store.save("device", deviceRow);
    }
    grant.put("used", true);
    store.save("oauth_grant", grant);
    return userTokens(c, grant, session, true);
  }

  /** Route by the signed bearer and tenant authority, independent of the request principal. */
  boolean nativeDevice(String raw) {
    ObjectNode claims = tokens.verify(raw);
    return store.tx(
        () -> {
          ObjectNode device = store.get("device", claims.path("did").asString(), false);
          return device != null && "native_tx".equals(device.path("authorizationMode").asString());
        });
  }

  /** A temporary response requires the same possession and binding as the original authority. */
  private ObjectNode suspendedDeviceSession(
      String id, ObjectNode holder, String account, String client, String source) {
    ObjectNode snapshot = store.get("device", id, false);
    if (snapshot == null || !snapshot.has("sessionId")) return null;
    ObjectNode session = store.byId("session", snapshot.path("sessionId").asString(), true);
    if (!sessions.uacUnavailable(session)) return null;
    ObjectNode device = store.get("device", id, true);
    if (UacSessions.nativeDeviceBound(device, session)
        && UacSessions.boundTo(holder, session)
        && (account == null || account.equals(session.path("accountId").asString()))
        && (source == null || source.equals(session.path("sessionId").asString()))
        && (client == null || client.equals(device.path("clientId").asString()))) return session;
    return null;
  }

  ObjectNode nativeIdentity(String raw, boolean profile) {
    ObjectNode claims = tokens.verify(raw);
    IamError.require(
        DeviceAccessAuthority.platformAudience(claims)
            && "device".equals(claims.path("ptyp").asString())
            && "device".equals(claims.path("ctx").asString())
            && "auriga.connect".equals(claims.path("scope").asString()),
        "invalid_token",
        401);
    return store.tx(
        () -> {
          var valid =
              deviceAuthority()
                  .credential(
                      claims.path("tid").asString(),
                      claims.path("sub").asString(),
                      claims.path("did").asString());
          if (valid == null
              && suspendedDeviceSession(
                      claims.path("did").asString(),
                      claims,
                      claims.path("sub").asString(),
                      null,
                      null)
                  != null) throw new AurigaException(CommonErrors.UNAVAILABLE);
          IamError.require(valid != null, "invalid_token", 401);
          ObjectNode device = store.get("device", valid.device(), false);
          IamError.require(
              device != null && "native_tx".equals(device.path("authorizationMode").asString()),
              "invalid_token",
              401);
          ObjectNode session = sessions.activeById(device.path("sessionId").asString());
          IamError.require(
              session != null
                  && UacSessions.boundTo(device, session)
                  && UacSessions.boundTo(claims, session),
              "invalid_token",
              401);
          ObjectNode account = store.get("account", valid.account(), false);
          ObjectNode provider =
              store.get("idp_provider", session.path("providerId").asString(), false);
          IamError.require(
              account != null
                  && "active".equals(account.path("status").asString())
                  && provider != null
                  && provider.path("enabled").asBoolean(),
              "invalid_token",
              401);
          if (profile) return DeviceProfile.project(account, valid.account(), valid.tenant());
          ObjectNode result =
              Json.object(
                  "accountId",
                  valid.account(),
                  "memberId",
                  valid.account(),
                  "tenantId",
                  valid.tenant(),
                  "deviceId",
                  valid.device(),
                  "clientId",
                  device.path("clientId"),
                  "providerId",
                  session.path("providerId"),
                  "authorizationMode",
                  "native_tx",
                  "expiresAt",
                  valid.expiresAt().isBefore(Instant.ofEpochSecond(claims.path("exp").asLong()))
                      ? valid.expiresAt().toString()
                      : Instant.ofEpochSecond(claims.path("exp").asLong()).toString());
          if (session.has("uacSessionBinding"))
            result.set("uacSessionBinding", session.path("uacSessionBinding"));
          return result;
        });
  }

  public ObjectNode userinfo(String raw) {
    ObjectNode claims = tokens.verify(raw);
    IamError.require(
        claims.path("ptyp").asString().equals("user")
            && scopes(claims.path("scope").asString()).contains("openid"),
        "invalid_token",
        401);
    return store.tenant(
        UUID.fromString(claims.path("tid").asString()),
        () -> {
          ObjectNode session = sessions.activeById(claims.path("sid").asString());
          IamError.require(session != null, "invalid_token", 401);
          ObjectNode account = store.get("account", claims.path("sub").asString(), false);
          ObjectNode info = Json.object("sub", claims.path("sub").asString());
          if (scopes(claims.path("scope").asString()).contains("profile"))
            info.put("name", account.path("displayName").asString());
          if (scopes(claims.path("scope").asString()).contains("email") && account.has("email")) {
            info.put("email", account.path("email").asString());
            info.put("email_verified", true);
          }
          return info;
        });
  }

  /** RFC7009-style possession proof; native public clients may revoke only their own device. */
  public ObjectNode revoke(Map<String, String> input) {
    OAuthClient c = client(input.get("client_id"));
    if (StandardDevices.client(c)) return standardDevices.revoke(c, input);
    if (!c.nativeConnect() || !authenticated(c, input.get("client_secret")))
      return error("invalid_client");
    if (!Set.of("client_id", "client_secret", "token", "token_type_hint")
        .containsAll(input.keySet())) return error("invalid_request");
    String raw = input.getOrDefault("token", "");
    if (raw.isEmpty() || raw.length() > 16384) return Json.object();
    // JWKS uses an isolated platform transaction. Verify before borrowing the
    // tenant connection, so a bounded pool never waits on its own connection.
    ObjectNode verified = null;
    try {
      verified = tokens.verify(raw);
    } catch (auriga.common.error.AurigaException invalid) {
      if (invalid.errorCode().httpStatus() != 400 && invalid.errorCode().httpStatus() != 401)
        throw invalid;
    }
    final ObjectNode claims = verified;
    return store.tx(
        () -> {
          String deviceId = null, accountId = null, sessionId = null;
          ObjectNode refresh = store.get("oauth_grant", Secrets.hash(raw), false);
          if (refresh != null
              && refresh.path("kind").asString().equals("refresh")
              && refresh.path("authorizationMode").asString().equals("native_tx")
              && refresh.path("clientId").asString().equals(c.id())) {
            deviceId = refresh.path("deviceId").asString();
            sessionId = refresh.path("sessionId").asString();
          } else {
            if (claims == null
                || !DeviceAccessAuthority.platformAudience(claims)
                || !claims.path("ptyp").asString().equals("device")
                || !claims.path("ctx").asString().equals("device")
                || !claims.path("scope").asString().equals("auriga.connect")
                || !c.tenant().toString().equals(claims.path("tid").asString()))
              return Json.object();
            deviceId = claims.path("did").asString();
            accountId = claims.path("sub").asString();
          }
          ObjectNode snapshot = store.get("device", deviceId, false);
          if (snapshot == null
              || !snapshot.path("clientId").asString().equals(c.id())
              || !snapshot.path("authorizationMode").asString().equals("native_tx")
              || accountId != null && !snapshot.path("accountId").asString().equals(accountId)
              || sessionId != null && !snapshot.path("sessionId").asString().equals(sessionId))
            return Json.object();
          ObjectNode backing = store.byId("session", snapshot.path("sessionId").asString(), true);
          ObjectNode device = store.get("device", deviceId, true);
          if (backing == null
              || device == null
              || !device.path("sessionId").asString().equals(backing.path("sessionId").asString())
              || !device.path("accountId").asString().equals(backing.path("accountId").asString())
              || !device.path("clientId").asString().equals(c.id())) return Json.object();
          sessions.revokeDevice(device);
          // All refresh generations point at this authority row and are now denied.
          // Do not revoke the backing session or any other device/session.
          return Json.object();
        });
  }

  static ObjectNode error(String error) {
    return Json.object("error", error);
  }
}
