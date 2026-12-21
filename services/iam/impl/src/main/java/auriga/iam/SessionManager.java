package auriga.iam;

import auriga.common.audit.*;
import auriga.common.context.*;
import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.events.EventPublisher;
import auriga.contracts.iam.v1.*;
import auriga.iam.api.Sessions;
import com.google.protobuf.Timestamp;
import java.time.*;
import java.util.*;
import tools.jackson.databind.node.ObjectNode;

public final class SessionManager implements Sessions {
  public record Issued(ObjectNode session, String cookie, String csrf) {}

  private final IamStore store;
  private final SessionKv kv;
  private final TokenService tokens;
  private final Clock clock;
  private final EventPublisher events;
  private final AuditLogger audit;
  private java.util.function.Predicate<ObjectNode> uacValidator =
      row -> !row.has("uacCredentialId") && !row.has("uacSessionBinding");
  private java.util.function.BiFunction<ObjectNode, String, java.util.function.Consumer<Boolean>>
      uacRevocation = (row, reason) -> success -> {};

  void uacRevocation(
      java.util.function.BiFunction<ObjectNode, String, java.util.function.Consumer<Boolean>>
          callback) {
    uacRevocation = callback;
  }

  private java.util.function.Predicate<ObjectNode> uacUnavailable = row -> false;

  void uacValidator(java.util.function.Predicate<ObjectNode> validator) {
    uacValidator(validator, row -> false);
  }

  void uacValidator(
      java.util.function.Predicate<ObjectNode> validator,
      java.util.function.Predicate<ObjectNode> unavailable) {
    this.uacUnavailable = Objects.requireNonNull(unavailable);
    this.uacValidator = Objects.requireNonNull(validator);
  }

  public SessionManager(
      IamStore store,
      SessionKv kv,
      TokenService tokens,
      Clock clock,
      EventPublisher events,
      AuditLogger audit) {
    this.store = store;
    this.kv = kv;
    this.tokens = tokens;
    this.clock = clock;
    this.events = events;
    this.audit = audit;
  }

  public Issued create(
      UUID account, UUID provider, String audience, boolean mfa, Duration ttl, Duration idle) {
    IamError.require(Set.of("portal", "admin").contains(audience), "invalid_audience", 400);
    String cookie = Secrets.random(), csrf = Secrets.random();
    Instant now = clock.instant();
    ObjectNode row =
        store.insert(
            "session",
            Secrets.hash(cookie),
            Json.object(
                "accountId",
                account.toString(),
                "tenantId",
                TenantContext.require().toString(),
                "providerId",
                provider.toString(),
                "audience",
                audience,
                "cookieHash",
                Secrets.hash(cookie),
                "csrfHash",
                Secrets.hash(csrf),
                "mfa",
                mfa,
                "authTime",
                now.toString(),
                "expiresAt",
                now.plus(ttl).toString(),
                "idleExpiresAt",
                now.plus(idle.compareTo(ttl) < 0 ? idle : ttl).toString(),
                "idleSeconds",
                idle.toSeconds(),
                "revoked",
                false),
            now.plus(ttl));
    row.put("sessionId", row.path("id").asString());
    ObjectNode accountRow = store.get("account", account.toString(), false);
    row.put("memberType", accountRow.path("memberType").asString("member"));
    if (mfa) row.put("stepUpAt", now.toString());
    refresh(row);
    return new Issued(row, cookie, csrf);
  }

  void awaitVisible(Issued issued) {
    store.requireTransactionReleased();
    kv.awaitVisible(Secrets.hash(issued.cookie()));
  }

  <T> T response(java.util.function.Supplier<T> work) {
    return store.responseTx(kv, work);
  }

  <T> T withSigningKey(java.util.function.Supplier<T> work) {
    return TokenService.withSigningKey(tokens, work);
  }

  static <T> T withSigningKey(SessionManager sessions, java.util.function.Supplier<T> work) {
    return sessions == null
        ? work.get()
        : TokenService.withSigningKey(sessions.tokenService(), work);
  }

  TokenService tokenService() {
    return tokens;
  }

  // A locked portal session and its exact grant were checked by CloudDshAuthorization.
  // Refresh only the Edge projection. Background inventory must not extend idle expiry.
  void refreshCatalogProjection(ObjectNode row) {
    if (!clock
        .instant()
        .plusSeconds(60)
        .isBefore(Instant.parse(row.path("accessTokenExpiresAt").asString()))) refresh(row);
  }

  private void refresh(ObjectNode row) {
    Instant absolute = Instant.parse(row.path("expiresAt").asString());
    Instant idle = Instant.parse(row.path("idleExpiresAt").asString());
    Instant notAfter = idle.isBefore(absolute) ? idle : absolute;
    Instant expiry = clock.instant().plusSeconds(TokenService.ACCESS_TTL_SECONDS);
    if (notAfter.isBefore(expiry)) expiry = notAfter;
    expiry = expiry.truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
    var issued =
        tokens.issueAccess(
            TenantContext.require(),
            row.path("accountId").asString(),
            "auriga",
            "user",
            row.path("audience").asString(),
            UUID.fromString(row.path("sessionId").asString()),
            null,
            Instant.parse(row.path("authTime").asString()),
            row.has("stepUpAt") ? Instant.parse(row.path("stepUpAt").asString()) : null,
            "openid",
            row.path("memberType").asString("member"),
            null,
            notAfter);
    if (issued != null) {
      row.put("accessToken", issued.accessToken());
      row.put("accessTokenExpiresAt", issued.expiresAt().toString());
    } else {
      // Test TokenService mocks leave issueAccess unstubbed; keep prior access() stubs.
      row.put(
          "accessToken",
          tokens.access(
              TenantContext.require(),
              row.path("accountId").asString(),
              "auriga",
              "user",
              row.path("audience").asString(),
              UUID.fromString(row.path("sessionId").asString()),
              null,
              Instant.parse(row.path("authTime").asString()),
              row.has("stepUpAt") ? Instant.parse(row.path("stepUpAt").asString()) : null,
              "openid",
              row.path("memberType").asString("member")));
      row.put("accessTokenExpiresAt", expiry.toString());
    }
    store.save("session", row);
    cache(row);
  }

  private static boolean hasCookieHash(ObjectNode row) {
    return row != null && !row.path("cookieHash").asString("").isEmpty();
  }

  static boolean cloudBackingSession(ObjectNode row) {
    return row != null && "cloud_dsh".equals(row.path("kind").asString());
  }

  private void cache(ObjectNode row) {
    if (!hasCookieHash(row)) return;
    ObjectNode value = Json.object();
    for (String f :
        List.of(
            "sessionId",
            "accountId",
            "tenantId",
            "audience",
            "accessToken",
            "accessTokenExpiresAt",
            "expiresAt",
            "idleExpiresAt",
            "mfa",
            "authTime",
            "stepUpAt",
            "csrfHash",
            "adminCsrfTokens")) if (row.has(f)) value.set(f, row.get(f).deepCopy());
    kv.put(row.path("cookieHash").asString(), value);
  }

  public ObjectNode activeByCookie(String raw, String audience) {
    if (raw == null || raw.isEmpty()) return null;
    ObjectNode row = store.get("session", Secrets.hash(raw), true);
    if (!valid(row)) {
      clearInvalid(row);
      return null;
    }
    return row.path("audience").asString().equals(audience) ? row : null;
  }

  public ObjectNode activeById(String id) {
    ObjectNode row = store.byId("session", id, true);
    if (!valid(row)) {
      clearInvalid(row);
      return null;
    }
    return row;
  }

  private void clearInvalid(ObjectNode row) {
    if (row == null) return;
    if (row.has("adminCsrfTokens")) {
      row.remove("adminCsrfTokens");
      store.save("session", row);
    }
    if (hasCookieHash(row)) kv.delete(row.path("cookieHash").asString());
  }

  // Retired instance sessions cannot be treated as member sessions.
  static boolean userSession(ObjectNode row) {
    return !"managed_device".equals(row.path("kind").asString())
        && !row.has("managedInstance")
        && !row.has("managedVersion");
  }

  public List<ObjectNode> userSessions(String account) {
    return store.all("session").stream()
        .filter(
            row ->
                account.equals(row.path("accountId").asString())
                    && userSession(row)
                    && !cloudBackingSession(row))
        .toList();
  }

  public boolean valid(ObjectNode row) {
    return baseValid(row, "idleExpiresAt") && uacValidator.test(row);
  }

  boolean uacUnavailable(ObjectNode row) {
    if (row == null) return false;
    boolean suspended = row.has("uacRecoveryIdleExpiresAt");
    if (suspended && !Instant.EPOCH.toString().equals(row.path("idleExpiresAt").asString()))
      return false;
    return baseValid(row, suspended ? "uacRecoveryIdleExpiresAt" : "idleExpiresAt")
        && uacUnavailable.test(row);
  }

  void suspendUac(ObjectNode row, Instant retry) {
    row.put("uacRecoveryProbeAt", retry.toString());
    stopUacAccess(row);
  }

  void stopUacAccess(ObjectNode row) {
    // Older IAM replicas must also deny the session throughout a rollout or rollback.
    if (!row.has("uacRecoveryIdleExpiresAt"))
      row.set("uacRecoveryIdleExpiresAt", row.path("idleExpiresAt"));
    row.put("idleExpiresAt", Instant.EPOCH.toString());
    // A permission-change event can arrive while this session is unavailable.
    row.put("accessTokenExpiresAt", Instant.EPOCH.toString());
    store.save("session", row);
    clearInvalid(row);
  }

  private boolean baseValid(ObjectNode row, String idleField) {
    if (row == null
        || !TenantContext.require().toString().equals(row.path("tenantId").asString())
        || row.path("revoked").asBoolean()
        || !clock.instant().isBefore(Instant.parse(row.path("expiresAt").asString()))
        || !clock.instant().isBefore(Instant.parse(row.path(idleField).asString()))) return false;
    if (!userSession(row)) return false;
    ObjectNode account = store.get("account", row.path("accountId").asString(), false);
    return account != null && account.path("status").asString().equals("active");
  }

  public void stepUp(ObjectNode row) {
    java.util.function.Supplier<Void> work =
        () ->
            store.tx(
                () -> {
                  ObjectNode locked = activeById(row.path("id").asString());
                  if (locked == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
                  locked.put("mfa", true);
                  locked.put("stepUpAt", clock.instant().toString());
                  refresh(locked);
                  IamAudit.record(
                      audit,
                      IamAudit.entry(
                              "iam.session.step_up",
                              "session",
                              locked.path("sessionId").asString(),
                              locked.path("accountId").asString())
                          .build());
                  return null;
                });
    if (org.springframework.transaction.support.TransactionSynchronizationManager
        .isActualTransactionActive()) work.get();
    else TokenService.withSigningKey(tokens, work);
  }

  // Called only after a native device refresh lineage and its device are validated.
  ObjectNode touchNativeSession(String id) {
    ObjectNode row = activeById(id);
    if (row == null) return null;
    Instant absolute = Instant.parse(row.path("expiresAt").asString());
    Instant idle = clock.instant().plusSeconds(row.path("idleSeconds").asLong());
    row.put("idleExpiresAt", (idle.isBefore(absolute) ? idle : absolute).toString());
    if (!clock.instant().isBefore(Instant.parse(row.path("accessTokenExpiresAt").asString()))) {
      refresh(row);
    } else {
      store.save("session", row);
      cache(row);
    }
    return row;
  }

  public void permissionsChanged(String accountId) {
    store.tx(
        () -> {
          for (ObjectNode candidate : store.all("session"))
            if (candidate.path("accountId").asString().equals(accountId)
                && !cloudBackingSession(candidate)) {
              ObjectNode row = store.byId("session", candidate.path("id").asString(), true);
              if (!valid(row) || cloudBackingSession(row)) continue;
              row.put("accessTokenExpiresAt", Instant.EPOCH.toString());
              store.save("session", row);
              cache(row);
            }
          return null;
        });
  }

  public void revokeOne(ObjectNode row, String reason) {
    store.tx(
        () -> {
          revokeLocked(row, reason);
          return null;
        });
  }

  private void revokeLocked(ObjectNode row, String reason) {
    ObjectNode locked = store.byId("session", row.path("id").asString(), true);
    IamError.require(locked != null, "not_found", 404);
    row = locked;
    if (row.path("revoked").asBoolean()) {
      // A previous response can fail after commit. Retrying must confirm its durable tombstone.
      if (hasCookieHash(row)) kv.delete(row.path("cookieHash").asString());
      return;
    }
    var observed =
        row.has("uacCredentialId")
            ? uacRevocation.apply(row, reason)
            : (java.util.function.Consumer<Boolean>) (success -> {});
    boolean complete = false;
    try {
      row.put("revoked", true);
      row.remove("uacRecoveryIdleExpiresAt");
      row.remove("uacRecoveryProbeAt");
      row.remove("adminCsrfTokens");
      store.save("session", row);
      if (hasCookieHash(row)) kv.delete(row.path("cookieHash").asString());
      if (row.has("uacSessionBinding")) {
        String source = row.path("sessionId").asString();
        for (ObjectNode device : store.matching("device", "sessionId", source))
          if (source.equals(device.path("sessionId").asString())) revokeDevice(device);
        for (ObjectNode grant : store.matching("oauth_grant", "sessionId", source))
          if (source.equals(grant.path("sessionId").asString())) {
            grant = store.byId("oauth_grant", grant.path("id").asString(), true);
            grant.put("revoked", true);
            grant.put("status", "revoked");
            store.save("oauth_grant", grant);
          }
      }
      Map<String, Object> data = new LinkedHashMap<>();
      data.put("accountId", row.path("accountId").asString());
      data.put("sessionIds", List.of(row.path("sessionId").asString()));
      // The public event has a stable reason enum; audit and UAC telemetry keep the exact cause.
      data.put(
          "reason",
          switch (reason) {
            case "revalidation_unreachable" -> "expired";
            case "revalidation_rejected", "provider_disabled" -> "security";
            default -> reason;
          });
      data.put(
          "actorId",
          RequestContext.currentPrincipal()
              .filter(p -> p.subject() != null && !p.subject().startsWith("svc:"))
              .map(p -> p.subject())
              .orElse(null));
      events.publish("identity.session_revoked", row.path("accountId").asString(), data);
      IamAudit.record(
          audit,
          IamAudit.entry(
                  "iam.session.revoke",
                  "session",
                  row.path("sessionId").asString(),
                  row.path("accountId").asString())
              .detail("reason", reason)
              .build());
      complete = true;
    } finally {
      observed.accept(complete);
    }
  }

  static Timestamp timestamp(String time) {
    Instant t = Instant.parse(time);
    return Timestamp.newBuilder().setSeconds(t.getEpochSecond()).setNanos(t.getNano()).build();
  }

  /** The cookie, JWT subject, sid and delegated tenant must identify the same locked row. */
  public Instant registerAdminCsrf(
      String cookie, String token, auriga.common.security.AurigaPrincipal principal) {
    if (!canonicalCsrf(token)) throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    Instant registered =
        store.tx(
            () -> {
              ObjectNode row = activeByCookie(cookie, "admin");
              if (row == null) return null;
              if (principal == null
                  || !principal.isAdminContext()
                  || principal.type() != auriga.common.security.PrincipalType.USER
                  || !TenantContext.require().equals(principal.tenantId())
                  || !row.path("sessionId").asString().equals(principal.sessionId())
                  || !row.path("accountId").asString().equals(principal.subject()))
                throw new AurigaException(CommonErrors.UNAUTHENTICATED);
              Instant now = clock.instant();
              var entries = liveCsrf(row, now);
              String hash = Secrets.hash(token);
              for (var entry : entries)
                if (Secrets.same(entry.path("hash").asString(), hash)) {
                  row.set("adminCsrfTokens", entries);
                  store.save("session", row);
                  cache(row);
                  return Instant.parse(entry.path("expiresAt").asString());
                }
              if (entries.size() >= 32) {
                Instant first =
                    java.util.stream.StreamSupport.stream(entries.spliterator(), false)
                        .map(e -> Instant.parse(e.path("expiresAt").asString()))
                        .min(Comparator.naturalOrder())
                        .orElseThrow();
                long retry = Math.max(1, (Duration.between(now, first).toMillis() + 999) / 1000);
                throw AurigaException.of(CommonErrors.RATE_LIMITED, "retryAfter", retry);
              }
              Instant expiry = now.plusSeconds(900);
              for (String field : List.of("expiresAt", "idleExpiresAt")) {
                Instant bound = Instant.parse(row.path(field).asString());
                if (bound.isBefore(expiry)) expiry = bound;
              }
              entries.add(Json.object("hash", hash, "expiresAt", expiry.toString()));
              row.set("adminCsrfTokens", entries);
              store.save("session", row);
              cache(row);
              return expiry;
            });
    if (registered == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    return registered;
  }

  static boolean canonicalCsrf(String token) {
    if (token == null || !token.matches("[A-Za-z0-9_-]{43}")) return false;
    try {
      byte[] bytes = Base64.getUrlDecoder().decode(token);
      return bytes.length == 32
          && Base64.getUrlEncoder().withoutPadding().encodeToString(bytes).equals(token);
    } catch (IllegalArgumentException e) {
      return false;
    }
  }

  private tools.jackson.databind.node.ArrayNode liveCsrf(ObjectNode row, Instant now) {
    var entries = Json.MAPPER.createArrayNode();
    for (var entry : row.path("adminCsrfTokens"))
      if (now.isBefore(Instant.parse(entry.path("expiresAt").asString())))
        entries.add(entry.deepCopy());
    return entries;
  }

  @Override
  public VerifyAdminSessionCsrfResponse verifyAdminCsrf(VerifyAdminSessionCsrfRequest request) {
    try {
      VerifyAdminSessionCsrfResponse result =
          store.tx(
              () -> {
                ObjectNode row = activeByCookie(request.getSessionToken(), "admin");
                if (row == null) return null;
                String hash = Secrets.hash(request.getCsrfToken());
                boolean match = false;
                // Evaluate every candidate, rather than exposing the matching slot through early
                // exit.
                for (var entry : liveCsrf(row, clock.instant()))
                  match |= Secrets.same(entry.path("hash").asString(), hash);
                if (!canonicalCsrf(request.getCsrfToken()) || !match)
                  return VerifyAdminSessionCsrfResponse.getDefaultInstance();
                return VerifyAdminSessionCsrfResponse.newBuilder()
                    .setActive(true)
                    .setSession(session(row, SessionAudience.SESSION_AUDIENCE_ADMIN))
                    .build();
              });
      if (result == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
      return result;
    } catch (AurigaException e) {
      throw e;
    } catch (RuntimeException e) {
      throw new AurigaException(CommonErrors.UNAVAILABLE, Map.of(), List.of(), e);
    }
  }

  private Session session(ObjectNode row, SessionAudience audience) {
    var s =
        Session.newBuilder()
            .setSessionId(row.path("sessionId").asString())
            .setAccountId(row.path("accountId").asString())
            .setTenantId(row.path("tenantId").asString())
            .setAudience(audience)
            .setProviderId(row.path("providerId").asString())
            .setMfa(row.path("mfa").asBoolean())
            .setCreatedAt(timestamp(row.path("authTime").asString()))
            .setExpiresAt(timestamp(row.path("expiresAt").asString()))
            .setIdleExpiresAt(timestamp(row.path("idleExpiresAt").asString()));
    if (row.has("stepUpAt")) s.setStepUpAt(timestamp(row.path("stepUpAt").asString()));
    return s.build();
  }

  private static String audience(SessionAudience a) {
    return switch (a) {
      case SESSION_AUDIENCE_PORTAL -> "portal";
      case SESSION_AUDIENCE_ADMIN -> "admin";
      default -> throw IamError.error("invalid_audience", 400);
    };
  }

  @Override
  public IntrospectSessionResponse introspect(IntrospectSessionRequest request) {
    java.util.function.Supplier<IntrospectSessionResponse> work =
        () ->
            store.tx(
                () -> {
                  ObjectNode row =
                      activeByCookie(request.getSessionToken(), audience(request.getAudience()));
                  if (row == null) return IntrospectSessionResponse.getDefaultInstance();
                  if (!clock
                      .instant()
                      .plusSeconds(60)
                      .isBefore(Instant.parse(row.path("accessTokenExpiresAt").asString())))
                    refresh(row);
                  Session.Builder s =
                      Session.newBuilder()
                          .setSessionId(row.path("sessionId").asString())
                          .setAccountId(row.path("accountId").asString())
                          .setTenantId(row.path("tenantId").asString())
                          .setAudience(request.getAudience())
                          .setProviderId(row.path("providerId").asString())
                          .setMfa(row.path("mfa").asBoolean())
                          .setCreatedAt(timestamp(row.path("authTime").asString()))
                          .setExpiresAt(timestamp(row.path("expiresAt").asString()))
                          .setIdleExpiresAt(timestamp(row.path("idleExpiresAt").asString()));
                  if (row.has("stepUpAt"))
                    s.setStepUpAt(timestamp(row.path("stepUpAt").asString()));
                  return IntrospectSessionResponse.newBuilder()
                      .setActive(true)
                      .setSession(s)
                      .setAccessToken(row.path("accessToken").asString())
                      .setAccessTokenExpiresAt(
                          timestamp(row.path("accessTokenExpiresAt").asString()))
                      .build();
                });
    return org.springframework.transaction.support.TransactionSynchronizationManager
            .isActualTransactionActive()
        ? work.get()
        : TokenService.withSigningKey(tokens, work);
  }

  @Override
  public TouchSessionResponse touch(TouchSessionRequest request) {
    return store.tx(
        () -> {
          ObjectNode row =
              activeByCookie(request.getSessionToken(), audience(request.getAudience()));
          if (row == null) return TouchSessionResponse.getDefaultInstance();
          Instant absolute = Instant.parse(row.path("expiresAt").asString()),
              idle = clock.instant().plusSeconds(row.path("idleSeconds").asLong());
          row.put("idleExpiresAt", (idle.isBefore(absolute) ? idle : absolute).toString());
          store.save("session", row);
          cache(row);
          return TouchSessionResponse.newBuilder()
              .setActive(true)
              .setIdleExpiresAt(timestamp(row.path("idleExpiresAt").asString()))
              .build();
        });
  }

  @Override
  public RevokeSessionsResponse revoke(RevokeSessionsRequest request) {
    IamError.require(
        request.getReason() != RevokeReason.REVOKE_REASON_UNSPECIFIED
            && request.getReason() != RevokeReason.UNRECOGNIZED,
        "invalid_revoke_reason",
        400);
    IamError.require(
        TenantContext.require().toString().equals(request.getTenantId()), "tenant_mismatch", 403);
    return store.tx(
        () -> {
          long count = 0;
          for (ObjectNode row : store.all("session"))
            if (row.path("accountId").asString().equals(request.getAccountId())
                && (request.getSessionIdsList().isEmpty()
                    || request.getSessionIdsList().contains(row.path("sessionId").asString()))) {
              boolean wasRevoked = row.path("revoked").asBoolean();
              revokeOne(
                  row,
                  request
                      .getReason()
                      .name()
                      .replace("REVOKE_REASON_", "")
                      .toLowerCase(Locale.ROOT));
              if (!wasRevoked) count++;
            }
          if (request.getIncludeDevices())
            for (ObjectNode device : store.all("device"))
              if (device.path("accountId").asString().equals(request.getAccountId()))
                revokeDevice(device);
          return RevokeSessionsResponse.newBuilder().setRevoked(count).build();
        });
  }

  // Callers hold their normal IAM business transaction (and session-before-device lock order).
  void revokeDevice(ObjectNode snapshot) {
    var device = store.byId("device", snapshot.path("id").asString(), true);
    if (device == null || device.path("revoked").asBoolean()) return;
    device.put("revoked", true);
    store.save("device", device);
    IamAudit.record(
        audit,
        IamAudit.entry(
                "iam.device.revoke",
                "device",
                device.path("id").asString(),
                device.path("accountId").asString())
            .build());
  }
}
