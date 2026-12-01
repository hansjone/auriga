package auriga.iam;

import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.security.*;
import auriga.iam.api.UacEnterpriseAdapter;
import auriga.iam.api.VerifiedAuthorDepartment;
import java.time.*;
import java.util.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Credentials, session generation and work registration commit in the session transaction. */
final class UacSessions implements VerifiedAuthorDepartment {
  static boolean boundTo(ObjectNode holder, ObjectNode session) {
    return session.has("uacCredentialId")
        ? session.has("uacSessionBinding")
            && holder.has("uacSessionBinding")
            && holder.path("uacSessionBinding").equals(session.path("uacSessionBinding"))
        : !holder.has("uacSessionBinding");
  }

  static boolean roundContains(ObjectNode credential, ObjectNode session) {
    for (JsonNode item : credential.path("roundSessions"))
      if (item.path("id").asString().equals(session.path("id").asString())
          && item.path("generation").asLong() == session.path("authGeneration").asLong())
        return true;
    return false;
  }

  final IamStore store;
  final UacCredentialCipher cipher;
  final UacEnterpriseAdapter adapter;
  final ProviderManager providers;
  final SessionManager sessions;
  final Clock clock;
  final UacRevalidationConfiguration policy;
  UacTelemetry telemetry;

  void installTelemetry(UacTelemetry value) {
    telemetry = value;
    sessions.uacRevocation(
        (row, reason) -> {
          var meta =
              Json.object(
                  "providerId",
                  row.path("providerId"),
                  "correlationId",
                  auriga.common.persistence.UuidV7.next().toString(),
                  "parentCorrelationId",
                  row.path("uacCorrelationId"),
                  "transactionId",
                  row.path("uacTransactionId"),
                  "configRevision",
                  row.path("configRevision"));
          meta.set("authGeneration", row.path("authGeneration"));
          meta.put("revocationPhase", "requested");
          var span = value.begin(meta, "session_revoke", null, Json.object());
          UUID tenant = TenantContext.require();
          java.util.function.Consumer<Boolean> finish =
              committed -> {
                try {
                  store.isolated(
                      tenant,
                      () -> {
                        span.end(
                            committed ? "completed" : "failure",
                            Json.object(
                                "faultReason",
                                reason,
                                "revocationPhase",
                                committed ? "committed" : "rolled_back"));
                        return null;
                      });
                } catch (RuntimeException failure) {
                  org.slf4j.LoggerFactory.getLogger("auriga.iam.uac")
                      .warn("UAC revocation diagnostic deferred");
                }
              };
          return success -> {
            if (org.springframework.transaction.support.TransactionSynchronizationManager
                .isSynchronizationActive())
              org.springframework.transaction.support.TransactionSynchronizationManager
                  .registerSynchronization(
                      new org.springframework.transaction.support.TransactionSynchronization() {
                        @Override
                        public void afterCompletion(int status) {
                          boolean committed = success && status == STATUS_COMMITTED;
                          store.afterConnectionReleased(() -> finish.accept(committed));
                        }
                      });
            else store.afterConnectionReleased(() -> finish.accept(success));
          };
        });
  }

  JsonNode observe(
      ObjectNode metadata,
      String stage,
      String purpose,
      JsonNode credential,
      java.util.function.Supplier<JsonNode> work) {
    return telemetry == null
        ? work.get()
        : telemetry.operation(metadata, stage, purpose, credential, work);
  }

  UacSessions(
      IamStore store,
      UacCredentialCipher cipher,
      UacEnterpriseAdapter adapter,
      ProviderManager providers,
      SessionManager sessions,
      Clock clock,
      UacRevalidationConfiguration policy) {
    this.store = store;
    this.cipher = cipher;
    this.adapter = adapter;
    this.providers = providers;
    this.sessions = sessions;
    this.clock = clock;
    this.policy = policy;
    sessions.uacValidator(this::valid, this::unavailable);
  }

  JsonNode seal(JsonNode credential, String provider) {
    return cipher.encrypt(
        credential.toString(), TenantContext.require(), UUID.fromString(provider));
  }

  ObjectNode open(JsonNode envelope, String provider) {
    return Json.read(cipher.decrypt(envelope, TenantContext.require(), UUID.fromString(provider)));
  }

  void established(ObjectNode tx, SessionManager.Issued issued) {
    if (!tx.has("uacCredential")) return;
    ObjectNode session = issued.session();
    // Keep the issued session on the transaction too, so replacement can fence it
    // even after the shorter-lived challenge/navigation record has expired.
    tx.put("uacIssuedSessionId", session.path("sessionId").asString());
    store.save("login_tx", tx);
    String provider = tx.path("providerId").asString(),
        account = session.path("accountId").asString();
    ObjectNode secret = open(tx.path("uacCredential"), provider);
    store.lock("uac-account:" + provider + ":" + account);
    String generationKey = "generation:" + provider + ":" + account;
    ObjectNode sequence = store.get("uac_credential", generationKey, true);
    if (sequence == null)
      sequence =
          store.insert(
              "uac_credential",
              generationKey,
              Json.object("providerId", provider, "kind", "generation", "generation", 0),
              null);
    long generation = Math.addExact(sequence.path("generation").asLong(), 1);
    sequence.put("generation", generation);
    store.save("uac_credential", sequence);
    String hash = Secrets.hash(secret.path("token").asString());
    ObjectNode credential = store.uacCredential(provider, account, hash);
    if (credential == null)
      credential =
          store.insert(
              "uac_credential",
              UUID.randomUUID().toString(),
              Json.object(
                  "kind",
                  "credential",
                  "providerId",
                  provider,
                  "accountId",
                  account,
                  "envelope",
                  seal(secret, provider),
                  "tokenHash",
                  hash,
                  "version",
                  1,
                  "updatedAt",
                  clock.instant().toString(),
                  "invalid",
                  false),
              null);
    session.put("uacCredentialId", credential.path("id").asString());
    session.put("authGeneration", generation);
    session.put("authenticatedAt", session.path("authTime").asString());
    session.set("uacCorrelationId", tx.path("correlationId"));
    session.set("uacTransactionId", tx.path("id"));
    ObjectNode snapshot = policy.policy();
    session.put("intervalSeconds", snapshot.path("intervalSeconds").asInt());
    session.put("configRevision", snapshot.path("configRevision").asLong());
    Instant next =
        Instant.parse(session.path("authTime").asString())
            .plusSeconds(snapshot.path("intervalSeconds").asInt());
    session.put("nextRevalidateAt", next.toString());
    session.set("uacLoginInfo", Json.object("purpose", "login_info", "status", "pending"));
    session.set(
        "uacSessionBinding",
        Json.object(
            "providerId",
            provider,
            "sourceSessionId",
            session.path("sessionId").asString(),
            "authGeneration",
            generation));
    store.save("session", session);
    String correlation = tx.path("correlationId").asString(tx.path("id").asString());
    enqueue(
        "info:" + session.path("sessionId").asString() + ":" + generation,
        Json.object(
            "kind",
            "info",
            "providerId",
            provider,
            "sessionId",
            session.path("sessionId").asString(),
            "authGeneration",
            generation,
            "credentialId",
            credential.path("id").asString(),
            "correlationId",
            correlation,
            "transactionId",
            tx.path("id"),
            "configRevision",
            snapshot.path("configRevision"),
            "nextAt",
            clock.instant().toString(),
            "nextRevalidateAt",
            session.path("nextRevalidateAt"),
            "intervalSeconds",
            session.path("intervalSeconds")));
    enqueue(
        "revalidate:" + session.path("sessionId").asString(),
        Json.object(
            "kind",
            "revalidate",
            "providerId",
            provider,
            "sessionId",
            session.path("sessionId").asString(),
            "authGeneration",
            generation,
            "credentialId",
            credential.path("id").asString(),
            "parentCorrelationId",
            correlation,
            "transactionId",
            tx.path("id"),
            "configRevision",
            snapshot.path("configRevision"),
            "correlationId",
            UUID.randomUUID().toString(),
            "nextAt",
            next.plusSeconds(jitter(session.path("sessionId").asString(), next)).toString()));
  }

  static long jitter(String session, Instant due) {
    return Long.parseLong(Secrets.hash(session + ":" + due).substring(0, 8), 16) % 31;
  }

  void enqueue(String key, ObjectNode data) {
    store.lock("uac-job:" + key);
    if (store.get("uac_job", key, false) == null) store.insert("uac_job", key, data, null);
    store.uacTenant();
  }

  boolean valid(ObjectNode session) {
    if (!session.has("uacCredentialId")) return !session.has("uacSessionBinding");
    ObjectNode credential = credentialFor(session);
    return credential != null
        && !session.has("uacRecoveryIdleExpiresAt")
        && !pastRetryDeadline(credential, session);
  }

  private boolean unavailable(ObjectNode session) {
    if (!session.has("uacCredentialId")) return false;
    ObjectNode credential = credentialFor(session);
    return credential != null
        && (session.has("uacRecoveryIdleExpiresAt")
            || (credential.path("recoverableTransport").asBoolean()
                    || activeLease(credential, clock.instant()))
                && pastRetryDeadline(credential, session));
  }

  static boolean activeLease(ObjectNode credential, Instant now) {
    return credential.has("leaseToken")
        && credential.has("leaseUntil")
        && now.isBefore(Instant.parse(credential.path("leaseUntil").asString()));
  }

  private boolean pastRetryDeadline(ObjectNode credential, ObjectNode session) {
    return roundContains(credential, session)
        && credential.has("retryDeadline")
        && !clock.instant().isBefore(Instant.parse(credential.path("retryDeadline").asString()));
  }

  private ObjectNode credentialFor(ObjectNode session) {
    ObjectNode provider = store.get("idp_provider", session.path("providerId").asString(), false);
    ObjectNode credential =
        store.byId("uac_credential", session.path("uacCredentialId").asString(), false);
    return provider != null
            && provider.path("enabled").asBoolean()
            && credential != null
            && !credential.path("invalid").asBoolean()
            && credential.path("providerId").equals(session.path("providerId"))
            && credential.path("accountId").equals(session.path("accountId"))
            && session.path("authGeneration").asLong() > 0
        ? credential
        : null;
  }

  static boolean nativeDeviceBound(ObjectNode device, ObjectNode session) {
    return device != null
        && session != null
        && session.has("uacCredentialId")
        && "native_tx".equals(device.path("authorizationMode").asString())
        && !device.path("revoked").asBoolean()
        && "auriga.connect".equals(device.path("scope").asString())
        && device.path("sessionId").equals(session.path("sessionId"))
        && device.path("providerId").equals(session.path("providerId"))
        && device.path("accountId").equals(session.path("accountId"))
        && boundTo(device, session);
  }

  @Override
  public String authorDepartment(AurigaPrincipal actor) {
    if (actor == null || TenantContext.current().filter(actor.tenantId()::equals).isEmpty())
      return "";
    return store.tx(
        () -> {
          ObjectNode session =
              switch (actor.type()) {
                case USER -> authorUserSession(actor);
                case DEVICE -> authorDeviceSession(actor);
                default -> null;
              };
          if (session == null
              || !actor.subject().equals(session.path("accountId").asString())
              || !session.hasNonNull("uacCredentialId")
              || !session.path("uacSessionBinding").isObject()
              || !sessions.valid(session)) return "";
          var info = session.path("uacLoginInfo");
          var department = info.path("department");
          return "login_info".equals(info.path("purpose").asString())
                  && "available".equals(info.path("status").asString())
                  && department.isString()
              ? department.asString().strip()
              : "";
        });
  }

  private ObjectNode authorUserSession(AurigaPrincipal actor) {
    String sid = actor.sessionId();
    if (sid == null
        || (actor.context() != TokenContext.PORTAL && actor.context() != TokenContext.ADMIN))
      return null;
    var session = store.byId("session", sid, true);
    return session != null
            && sid.equals(session.path("sessionId").asString())
            && actor.context().claimValue().equals(session.path("audience").asString())
        ? session
        : null;
  }

  private ObjectNode authorDeviceSession(AurigaPrincipal actor) {
    if (actor.context() != TokenContext.DEVICE || actor.deviceId() == null) return null;
    var device = store.get("device", actor.deviceId(), false);
    if (device == null || !actor.subject().equals(device.path("accountId").asString())) return null;
    String sourceId = device.path("uacSessionBinding").path("sourceSessionId").asString();
    if (sourceId.isEmpty() || !sourceId.equals(device.path("sessionId").asString())) return null;
    var session = store.byId("session", sourceId, true);
    if (session == null
        || !sourceId.equals(session.path("sessionId").asString())
        || !"portal".equals(session.path("audience").asString())) return null;
    // Follow the same lock order as device refresh and confirm the binding after both reads.
    device = store.get("device", actor.deviceId(), true);
    if (device == null
        || device.path("revoked").asBoolean()
        || !actor.subject().equals(device.path("accountId").asString())
        || !sourceId.equals(device.path("sessionId").asString())
        || !StandardDevices.scopes(device.path("scope").asString()).contains("auriga.connect")
        || (device.hasNonNull("expiresAt")
            && !clock.instant().isBefore(Instant.parse(device.path("expiresAt").asString())))
        || !boundTo(device, session)) return null;
    return session;
  }

  ObjectNode credentials(AurigaPrincipal principal) {
    if (principal == null || !principal.tenantId().equals(TenantContext.require()))
      throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    ObjectNode session;
    if (principal.type() == PrincipalType.USER)
      session = sessions.activeById(principal.sessionId());
    else if (principal.type() == PrincipalType.DEVICE
        && principal.deviceId() != null
        && principal.context() == TokenContext.DEVICE) {
      ObjectNode snapshot = store.get("device", principal.deviceId(), false);
      if (snapshot == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
      session = sessions.activeById(snapshot.path("sessionId").asString());
      ObjectNode device = store.get("device", principal.deviceId(), true);
      if (device == null
          || device.path("revoked").asBoolean()
          || !StandardDevices.scopes(device.path("scope").asString()).contains("auriga.connect")
          || session == null
          || !"portal".equals(session.path("audience").asString())
          || !device.path("uacSessionBinding").equals(session.path("uacSessionBinding"))
          || !device.path("accountId").asString().equals(principal.subject()))
        throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    } else throw new AurigaException(CommonErrors.FORBIDDEN);
    if (session == null
        || principal.type() == PrincipalType.USER
            && !principal.context().name().equalsIgnoreCase(session.path("audience").asString())
        || !session.path("accountId").asString().equals(principal.subject())
        || !session.has("uacCredentialId")) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    ObjectNode result = material(session);
    // A browser user has no device identity. Only the authenticated device consumer
    // receives the complete frozen UacCredentialBinding; never invent a device ID.
    if (principal.type() == PrincipalType.DEVICE) {
      ObjectNode device = store.get("device", principal.deviceId(), false);
      Instant expiry =
          StandardDevices.minimum(
              Instant.parse(session.path("expiresAt").asString()),
              Instant.parse(session.path("idleExpiresAt").asString()));
      if (device.has("expiresAt"))
        expiry =
            StandardDevices.minimum(expiry, Instant.parse(device.path("expiresAt").asString()));
      if (!clock.instant().isBefore(expiry))
        throw new AurigaException(CommonErrors.UNAUTHENTICATED);
      ObjectNode binding = ((ObjectNode) session.path("uacSessionBinding")).deepCopy();
      binding.put("tenantId", TenantContext.require().toString());
      binding.put("memberId", session.path("accountId").asString());
      binding.put("deviceId", principal.deviceId());
      binding.put("expiresAt", expiry.toString());
      binding.set("credentialVersion", result.path("credentialVersion"));
      result.set("binding", binding);
      new ContractSchemas()
          .validate(
              "plugin/shell-auth-control.schema.json#/$defs/ShellAuthHostCredentials", result);
    }
    return result;
  }

  /** Only the shared task authority calls this after live Workspace and task checks. */
  ObjectNode sharedCredentials(String account, String platformSession) {
    ObjectNode session = sessions.activeById(platformSession);
    if (session == null
        || !"portal".equals(session.path("audience").asString())
        || session.has("managedInstance")
        || !account.equals(session.path("accountId").asString())
        || !session.has("uacCredentialId")) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    return material(session);
  }

  private ObjectNode material(ObjectNode session) {
    ObjectNode credential =
        store.byId("uac_credential", session.path("uacCredentialId").asString(), false);
    if (credential == null
        || credential.path("invalid").asBoolean()
        || !credential.path("accountId").equals(session.path("accountId"))
        || !credential.path("providerId").equals(session.path("providerId")))
      throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    ObjectNode secret = open(credential.path("envelope"), session.path("providerId").asString());
    return Json.object(
        "empNo", secret.path("empNo"),
        "token", secret.path("token"),
        "updatedAt", credential.path("updatedAt"),
        "credentialVersion", credential.path("version"));
  }
}
