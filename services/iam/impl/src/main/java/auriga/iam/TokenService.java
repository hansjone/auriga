package auriga.iam;

import auriga.iam.api.*;
import com.nimbusds.jose.*;
import com.nimbusds.jose.crypto.*;
import com.nimbusds.jose.jwk.*;
import com.nimbusds.jwt.*;
import java.time.*;
import java.util.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

public final class TokenService
    implements InternalTokenIssuer, auriga.iam.api.CredentialMetadataSource {
  /** Max platform/AI access JWT and managed-model verification lease; capped by backing expiry. */
  static final long ACCESS_TTL_SECONDS = Duration.ofDays(3).toSeconds();

  /** Installation/service JWT TTL; publishers still refresh periodically for rotation. */
  public static final long INTERNAL_SERVICE_TTL_SECONDS = Duration.ofDays(1).toSeconds();

  /**
   * Prefer shrinking issued exp by the maximum {@link auriga.common.security.AccessTokenSettings}
   * clock skew so a JWT cannot outlive session/device notAfter after verifier grace. When remaining
   * lifetime is at most this window, issue until notAfter instead of refusing (short idle policies
   * and late refresh still get a usable ticket).
   */
  static final long ACCESS_EXP_SKEW_SECONDS = 120;

  private static final org.slf4j.Logger LOG = org.slf4j.LoggerFactory.getLogger(TokenService.class);

  private record SigningKeySnapshot(TokenService owner, ECKey key, RuntimeException failure) {}

  private static final ScopedValue<SigningKeySnapshot> REQUEST_SIGNING_KEY =
      ScopedValue.newInstance();

  private final java.util.concurrent.ConcurrentMap<
          String, auriga.iam.api.CredentialMetadataSource.Entry>
      credentialMetadata = new java.util.concurrent.ConcurrentHashMap<>();
  private final SigningKeys keys;
  private final CredentialInstallationScope installation;
  private final ContractSchemas schemas;
  private final PermissionResolver permissions;
  private final Clock clock;
  private final String issuer;
  private final Set<String> acceptedIssuers;
  private final Map<String, String> internalSecrets;

  /**
   * Snapshot the current authoritative key before a transaction, for this request only. Reentrant
   * when a caller already bound a request signing key for the same {@link TokenService} instance.
   */
  <T> T withSigningKey(java.util.function.Supplier<T> work) {
    return withSigningKey(this, work);
  }

  /**
   * Static entry point so callers still execute {@code work} when {@code tokens} is an unstubbed
   * test mock, while real {@link TokenService} instances always prefetch outside transactions.
   * Prefetch failures are deferred until {@link #sign} is actually invoked so requests that do not
   * issue tokens preserve their original validation and non-refreshing responses.
   */
  static <T> T withSigningKey(TokenService tokens, java.util.function.Supplier<T> work) {
    if (tokens == null) return work.get();
    if (REQUEST_SIGNING_KEY.isBound() && REQUEST_SIGNING_KEY.get().owner() == tokens) {
      return work.get();
    }
    ECKey key;
    RuntimeException failure = null;
    try {
      key = tokens.prefetchSigningKey();
    } catch (RuntimeException ex) {
      key = null;
      failure = ex;
    }
    if (key == null && failure == null) return work.get();
    SigningKeySnapshot snapshot = new SigningKeySnapshot(tokens, key, failure);
    return ScopedValue.where(REQUEST_SIGNING_KEY, snapshot).call(work::get);
  }

  ECKey prefetchSigningKey() {
    return keys == null ? null : keys.current();
  }

  public TokenService(
      SigningKeys keys,
      ContractSchemas schemas,
      PermissionResolver permissions,
      Clock clock,
      String issuer,
      Map<String, String> internalSecretHashes) {
    this(keys, schemas, permissions, clock, issuer, internalSecretHashes, List.of());
  }

  public TokenService(
      SigningKeys keys,
      ContractSchemas schemas,
      PermissionResolver permissions,
      Clock clock,
      String issuer,
      Map<String, String> internalSecretHashes,
      List<String> allowedOrigins) {
    this(keys, schemas, permissions, clock, issuer, internalSecretHashes, allowedOrigins, null);
  }

  public TokenService(
      SigningKeys keys,
      ContractSchemas schemas,
      PermissionResolver permissions,
      Clock clock,
      String issuer,
      Map<String, String> internalSecretHashes,
      List<String> allowedOrigins,
      CredentialInstallationScope installation) {
    this.keys = keys;
    this.installation = installation;
    this.schemas = schemas;
    this.permissions = permissions;
    this.clock = clock;
    this.issuer = issuer.replaceAll("/$", "");
    this.acceptedIssuers = auriga.common.web.LinkOrigins.issuerOrigins(this.issuer, allowedOrigins);
    this.internalSecrets = Map.copyOf(internalSecretHashes);
    var unique = new HashSet<String>();
    for (String digest : internalSecrets.values())
      if (!unique.add(digest.toLowerCase(Locale.ROOT)))
        throw new IllegalStateException("Internal services must use distinct installation secrets");
  }

  public String issuer() {
    return issuer;
  }

  /**
   * Only a trusted request origin also approved by this issuer configuration can select an alias.
   */
  public String requestIssuer() {
    String selected = auriga.common.web.LinkOrigins.currentOr(issuer);
    return acceptedIssuers.contains(selected) ? selected : issuer;
  }

  public String access(
      UUID tenant,
      String subject,
      String audience,
      String principalType,
      String context,
      UUID session,
      UUID device,
      Instant authTime,
      Instant stepUp,
      String scope) {
    return access(
        tenant,
        subject,
        audience,
        principalType,
        context,
        session,
        device,
        authTime,
        stepUp,
        scope,
        "member");
  }

  public String access(
      UUID tenant,
      String subject,
      String audience,
      String principalType,
      String context,
      UUID session,
      UUID device,
      Instant authTime,
      Instant stepUp,
      String scope,
      String memberType) {
    return access(
        tenant,
        subject,
        audience,
        principalType,
        context,
        session,
        device,
        authTime,
        stepUp,
        scope,
        memberType,
        null);
  }

  String access(
      UUID tenant,
      String subject,
      String audience,
      String principalType,
      String context,
      UUID session,
      UUID device,
      Instant authTime,
      Instant stepUp,
      String scope,
      String memberType,
      JsonNode uacSessionBinding) {
    return issueAccess(
            tenant,
            subject,
            audience,
            principalType,
            context,
            session,
            device,
            authTime,
            stepUp,
            scope,
            memberType,
            uacSessionBinding,
            null)
        .accessToken();
  }

  /** Issue a platform/device access JWT; notAfter clamps exp to session/device deadlines. */
  IssuedToken issueAccess(
      UUID tenant,
      String subject,
      String audience,
      String principalType,
      String context,
      UUID session,
      UUID device,
      Instant authTime,
      Instant stepUp,
      String scope,
      String memberType,
      JsonNode uacSessionBinding,
      Instant notAfter) {
    IamError.require(
        !"internal_service".equals(principalType) && !"auriga.internal".equals(audience),
        "invalid_audience",
        400);
    IamError.validate(uacSessionBinding == null || "device".equals(context));
    // Instance tokens can only be issued after the dedicated internal workspace checks.
    IamError.validate(
        tenant != null
            && subject != null
            && !subject.isBlank()
            && audience != null
            && !audience.isBlank()
            && switch (context == null ? "" : context) {
              case "portal", "admin" ->
                  "user".equals(principalType)
                      && session != null
                      && device == null
                      && !"auriga.ai-gateway".equals(audience);
              case "device" -> "device".equals(principalType) && device != null && session == null;
              case "service" ->
                  "service_account".equals(principalType)
                      && session == null
                      && device == null
                      && !"auriga.ai-gateway".equals(audience);
              default -> false;
            });
    Set<String> effective = permissions.resolve(tenant, subject, context);
    if ("device".equals(context) && "auriga.ai-gateway".equals(audience)) {
      effective = new HashSet<>(effective);
      effective.retainAll(StandardDevices.AI);
    }
    var perms =
        ("device".equals(context) && "auriga".equals(audience)
                ? devicePermissions(effective).stream()
                : effective.stream().filter(p -> allowedPermission(p, context)))
            .sorted()
            .toList();
    ObjectNode claims = base(tenant, subject, audience, principalType, context);
    Instant expiry = clampAccessExpiry(clock.instant().plusSeconds(ACCESS_TTL_SECONDS), notAfter);
    IamError.require(clock.instant().isBefore(expiry), "invalid_grant", 400);
    claims.put("exp", expiry.getEpochSecond());
    claims.set("perms", Json.MAPPER.valueToTree(perms));
    claims.put("scope", scope);
    if (session != null) claims.put("sid", session.toString());
    if (device != null) claims.put("did", device.toString());
    if (authTime != null) claims.put("auth_time", authTime.getEpochSecond());
    if (stepUp != null) claims.put("stepup_time", stepUp.getEpochSecond());
    if ("user".equals(principalType) || "device".equals(principalType))
      claims.put("mtyp", memberType);
    if (uacSessionBinding != null) claims.set("uacSessionBinding", uacSessionBinding);
    return new IssuedToken(signAccess(claims), expiry);
  }

  static boolean allowedPermission(String permission, String context) {
    if ("instance".equals(context))
      return Set.of("ai.models.invoke", "ai.usage.read").contains(permission);
    if ("device".equals(context))
      return permission.equals("auriga.connect")
          || permission.startsWith("auriga.connect.")
              && !permission.matches(".*\\.(write|admin|grant)(\\..*)?");
    if ("portal".equals(context))
      return !(M3PermissionCatalog.adminOnly(permission)
          || permission.startsWith("iam.")
          || permission.startsWith("org.")
          || permission.startsWith("ops.")
          || permission.matches(".*\\.(admin|grant)(\\..*)?"));
    return "admin".equals(context) || "service".equals(context);
  }

  static Set<String> devicePermissions(Set<String> effective) {
    Set<String> result = new TreeSet<>();
    for (String permission : effective) {
      if (!allowedPermission(permission, "device")) continue;
      result.add(permission);
    }
    String capability = "auriga.connect.resources.use";
    if (result.contains(capability))
      for (String mapped : M3PermissionCatalog.devicePermissions(capability))
        if (effective.contains(mapped)) result.add(mapped);
    if (result.contains("auriga.connect.collab.use")) result.add("collab.msgnet.read");
    return Set.copyOf(result);
  }

  record IssuedToken(String accessToken, Instant expiresAt) {}

  /** Cap access exp by notAfter, reserving skew only while that still leaves a usable lifetime. */
  Instant clampAccessExpiry(Instant proposed, Instant notAfter) {
    Instant expiry = proposed;
    if (notAfter != null && notAfter.isBefore(expiry)) expiry = notAfter;
    if (notAfter != null) {
      Instant skewSafe = notAfter.minusSeconds(ACCESS_EXP_SKEW_SECONDS);
      if (clock.instant().isBefore(skewSafe) && skewSafe.isBefore(expiry)) expiry = skewSafe;
    }
    return expiry.truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
  }

  IssuedToken standardDevice(
      DeviceAccessAuthority.Identity identity,
      ObjectNode session,
      String audience,
      String scope,
      Set<String> effective,
      String memberType) {
    ObjectNode claims =
        base(UUID.fromString(identity.tenant()), identity.account(), audience, "device", "device");
    Instant expiry =
        clampAccessExpiry(clock.instant().plusSeconds(ACCESS_TTL_SECONDS), identity.expiresAt());
    IamError.require(clock.instant().isBefore(expiry), "invalid_grant", 400);
    claims.put("exp", expiry.getEpochSecond());
    claims.put("did", identity.device());
    claims.put("scope", scope);
    claims.put("mtyp", memberType);
    claims.put("auth_time", Instant.parse(session.path("authTime").asString()).getEpochSecond());
    var granted = "auriga".equals(audience) ? devicePermissions(effective) : effective;
    claims.set("perms", Json.MAPPER.valueToTree(granted.stream().sorted().toList()));
    if (session.has("uacSessionBinding"))
      claims.set("uacSessionBinding", session.path("uacSessionBinding"));
    return new IssuedToken(signAccess(claims), expiry);
  }

  IssuedToken managedDevice(
      UUID tenant, String owner, UUID device, Instant expiresAt, String memberType) {
    return managedDevice(
        tenant, owner, device, expiresAt, memberType, Set.of("auriga.connect.collab.use"));
  }

  IssuedToken managedDevice(
      UUID tenant,
      String owner,
      UUID device,
      Instant expiresAt,
      String memberType,
      Set<String> effective) {
    ObjectNode claims = base(tenant, owner, "auriga", "device", "device");
    claims.put("did", device.toString());
    claims.put("scope", "auriga.connect");
    claims.put("mtyp", memberType);
    // The managed model credential remains separate from the platform credential.
    var granted = new HashSet<>(effective);
    granted.removeIf(
        p ->
            allowedPermission(p, "device")
                && !Set.of("auriga.connect.collab.use", "auriga.connect.resources.use")
                    .contains(p));
    claims.set(
        "perms", Json.MAPPER.valueToTree(devicePermissions(granted).stream().sorted().toList()));
    Instant expiry = clampAccessExpiry(clock.instant().plusSeconds(ACCESS_TTL_SECONDS), expiresAt);
    claims.put("exp", expiry.getEpochSecond());
    return new IssuedToken(signAccess(claims), expiry);
  }

  IssuedToken deviceAi(
      DeviceAccessAuthority.Identity identity,
      Instant authTime,
      String memberType,
      Set<String> effective,
      JsonNode uacSessionBinding) {
    if (!effective.contains(DeviceAiResource.INVOKE)) return null;
    Instant expires =
        clampAccessExpiry(clock.instant().plusSeconds(ACCESS_TTL_SECONDS), identity.expiresAt());
    if (!clock.instant().isBefore(expires)) return null;
    long expiry = expires.getEpochSecond();
    ObjectNode claims =
        base(
            UUID.fromString(identity.tenant()),
            identity.account(),
            "auriga.ai-gateway",
            "device",
            "device");
    claims.put("exp", expiry);
    claims.put("did", identity.device());
    claims.put("scope", "auriga.connect");
    claims.put("mtyp", memberType);
    claims.put("auth_time", authTime.getEpochSecond());
    claims.set("perms", Json.MAPPER.valueToTree(List.of(DeviceAiResource.INVOKE)));
    if (uacSessionBinding != null) claims.set("uacSessionBinding", uacSessionBinding);
    return new IssuedToken(signAccess(claims), Instant.ofEpochSecond(expiry));
  }

  IssuedToken instanceAi(
      UUID tenant, UUID owner, UUID instance, long version, Set<String> effective) {
    IamError.validate(
        tenant != null
            && owner != null
            && instance != null
            && version >= 1
            && version <= 9007199254740991L);
    List<String> perms =
        effective.stream().filter(p -> allowedPermission(p, "instance")).sorted().toList();
    if (perms.isEmpty())
      throw new auriga.common.error.AurigaException(auriga.common.error.CommonErrors.FORBIDDEN);
    ObjectNode claims = base(tenant, owner.toString(), "auriga.ai-gateway", "user", "instance");
    claims.put("instanceId", instance.toString());
    claims.put("credentialVersion", version);
    claims.set("perms", Json.MAPPER.valueToTree(perms));
    return new IssuedToken(signAccess(claims), Instant.ofEpochSecond(claims.path("exp").asLong()));
  }

  String systemNetwork(
      UUID tenant,
      UUID subject,
      UUID endpoint,
      UUID host,
      String bootstrap,
      long epoch,
      long revision,
      Instant until) {
    var claims = base(tenant, subject.toString(), "auriga", "service_account", "service");
    claims.put("scope", "auriga.system.network");
    claims.put("systemEndpoint", endpoint.toString());
    claims.put("systemHost", host.toString());
    if (!bootstrap.isEmpty()) claims.put("systemBootstrap", bootstrap);
    claims.put("placementEpoch", epoch);
    claims.put("placementRevision", revision);
    claims.put("exp", until.getEpochSecond());
    claims.putArray("perms").add("collab.msgnet.read");
    return signAccess(claims);
  }

  private ObjectNode base(UUID tenant, String sub, String aud, String type, String context) {
    long now = clock.instant().getEpochSecond();
    return Json.object(
        "iss",
        requestIssuer(),
        "sub",
        sub,
        "aud",
        aud,
        "iat",
        now,
        "nbf",
        now,
        "exp",
        now + ACCESS_TTL_SECONDS,
        "jti",
        Secrets.random(),
        "tid",
        tenant.toString(),
        "ptyp",
        type,
        "ctx",
        context);
  }

  private String signAccess(ObjectNode claims) {
    schemas.validate("auth/access-token.schema.json", claims);
    return sign(claims, "at+jwt");
  }

  private String sign(ObjectNode claims, String typ) {
    try {
      ECKey key;
      if (REQUEST_SIGNING_KEY.isBound() && REQUEST_SIGNING_KEY.get().owner() == this) {
        SigningKeySnapshot snapshot = REQUEST_SIGNING_KEY.get();
        if (snapshot.failure() != null) throw snapshot.failure();
        key = snapshot.key();
      } else {
        if (org.springframework.transaction.support.TransactionSynchronizationManager
            .isActualTransactionActive()) {
          LOG.warn(
              "Token signing invoked inside an active transaction without withSigningKey(); "
                  + "prefetch signing key before starting the transaction to avoid REQUIRES_NEW pool deadlock");
        }
        key = keys.current();
      }
      SignedJWT jwt =
          new SignedJWT(
              new JWSHeader.Builder(JWSAlgorithm.ES256)
                  .type(new JOSEObjectType(typ))
                  .keyID(key.getKeyID())
                  .build(),
              JWTClaimsSet.parse(claims.toString()));
      jwt.sign(new ECDSASigner(key));
      return jwt.serialize();
    } catch (JOSEException | java.text.ParseException e) {
      throw new IllegalStateException(e);
    }
  }

  public String idToken(JsonNode session, String clientId, String nonce) {
    ObjectNode c =
        Json.object(
            "iss",
            requestIssuer(),
            "sub",
            session.path("accountId").asString(),
            "aud",
            clientId,
            "iat",
            clock.instant().getEpochSecond(),
            "exp",
            clock.instant().plusSeconds(300).getEpochSecond(),
            "auth_time",
            Instant.parse(session.path("authTime").asString()).getEpochSecond());
    if (!nonce.isEmpty()) c.put("nonce", nonce);
    return sign(c, "JWT");
  }

  private static ECKey findKey(ObjectNode jwks, String kid) throws java.text.ParseException {
    if (jwks == null || kid == null) return null;
    for (JsonNode k : jwks.path("keys")) {
      if (k.path("kid").asString().equals(kid)) return ECKey.parse(k.toString());
    }
    return null;
  }

  public ObjectNode verify(String token) {
    try {
      SignedJWT jwt = SignedJWT.parse(token);
      IamError.require(
          JWSAlgorithm.ES256.equals(jwt.getHeader().getAlgorithm())
              && new JOSEObjectType("at+jwt").equals(jwt.getHeader().getType()),
          "invalid_token",
          401);
      ECKey key = findKey(keys.jwksCached(), jwt.getHeader().getKeyID());
      if (key == null) {
        key = findKey(keys.jwks(), jwt.getHeader().getKeyID());
      }
      IamError.require(key != null && jwt.verify(new ECDSAVerifier(key)), "invalid_token", 401);
      ObjectNode c = Json.read(jwt.getJWTClaimsSet().toString());
      schemas.validate("auth/access-token.schema.json", c);
      IamError.require(
          acceptedIssuers.contains(c.path("iss").asString())
              && c.path("exp").asLong() > clock.instant().getEpochSecond()
              && c.path("nbf").asLong() <= clock.instant().getEpochSecond() + 30
              && !c.path("ptyp").asString().equals("internal_service"),
          "invalid_token",
          401);
      return c;
    } catch (JOSEException | java.text.ParseException e) {
      throw IamError.error("invalid_token", 401);
    }
  }

  @Override
  public String issue(String service, String installationSecret) {
    IamError.require(
        service.matches("[a-z][a-z0-9-]{1,62}")
            && Secrets.same(internalSecrets.get(service), Secrets.hash(installationSecret)),
        "invalid_service_credentials",
        401);
    var claims =
        base(
            SigningKeys.PLATFORM,
            "svc:" + service,
            "auriga.internal",
            "internal_service",
            "service");
    claims.put("exp", clock.instant().getEpochSecond() + INTERNAL_SERVICE_TTL_SECONDS);
    String jwt = signAccess(claims);
    credentialMetadata.put(
        service,
        new auriga.iam.api.CredentialMetadataSource.Entry(
            "service:" + service,
            "service",
            "iam-service-issuance",
            Instant.ofEpochSecond(claims.path("iat").asLong()).toString(),
            Instant.ofEpochSecond(claims.path("iat").asLong()),
            Instant.ofEpochSecond(claims.path("exp").asLong()),
            "active"));
    return jwt;
  }

  @Override
  public String name() {
    return "iam-service-issuance";
  }

  @Override
  public auriga.iam.api.CredentialMetadataSource.Snapshot snapshot() {
    if (installation == null
        || !installation.permits(auriga.common.context.TenantContext.require()))
      return new auriga.iam.api.CredentialMetadataSource.Snapshot(
          List.of(),
          List.of(new auriga.iam.api.CredentialMetadataSource.Gap(name(), "installation_scope")));
    var entries =
        internalSecrets.keySet().stream()
            .map(credentialMetadata::get)
            .filter(Objects::nonNull)
            .toList();
    var gaps =
        internalSecrets.keySet().stream()
            .filter(s -> !credentialMetadata.containsKey(s))
            .map(
                s ->
                    new auriga.iam.api.CredentialMetadataSource.Gap("service:" + s, "not_reported"))
            .toList();
    return new auriga.iam.api.CredentialMetadataSource.Snapshot(
        entries,
        internalSecrets.isEmpty()
            ? List.of(new auriga.iam.api.CredentialMetadataSource.Gap(name(), "not_configured"))
            : gaps);
  }
}
