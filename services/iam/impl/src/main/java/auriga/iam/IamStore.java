package auriga.iam;

import auriga.common.context.TenantContext;
import auriga.common.persistence.TenantTransactionManager;
import auriga.common.persistence.UuidV7;
import java.time.*;
import java.util.*;
import java.util.function.Supplier;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.node.ObjectNode;

/** Fixed table allowlist, parameterized SQL, explicit tenant predicate plus FORCE RLS. */
public final class IamStore {
  private static final Set<String> TABLES =
      Set.of(
          "account",
          "idp_provider",
          "identity",
          "login_tx",
          "session",
          "session_kv",
          "device",
          "signing_key",
          "emergency_account",
          "oauth_grant",
          "account_link_log",
          "rate_limit",
          "team_account",
          "team_totp",
          "team_passkey",
          "team_ceremony",
          "qr_challenge",
          "network_ticket",
          "network_ingress",
          "network_policy",
          "network_grant",
          "network_config",
          "uac_challenge",
          "uac_credential",
          "uac_job",
          "uac_navigation",
          "uac_suppression",
          "uac_diagnostics");
  private final JdbcTemplate jdbc;
  private final TransactionTemplate transactions;
  private final ScopedValue<Set<String>> responseProjections = ScopedValue.newInstance();

  public IamStore(JdbcTemplate jdbc, TenantTransactionManager manager) {
    this.jdbc = jdbc;
    transactions = new TransactionTemplate(manager);
  }

  JdbcTemplate networkJdbc() {
    return jdbc;
  }

  record DepartmentLogin(
      UUID id, UUID provider, UUID account, String employee, long generation, String department) {}

  List<DepartmentLogin> pendingDepartments(Instant now) {
    // A later failed/pending lookup cannot invalidate a verified result. Ignore
    // superseded successes and identities linked after the original sign-in.
    return jdbc.query(
        """
        SELECT s.id, s.provider_id, s.data->>'accountId', i.data->>'subject',
               s.data->>'authGeneration', s.data->'uacLoginInfo'->>'department'
        FROM iam.session s
        LEFT JOIN iam.identity i ON i.tenant_id=s.tenant_id AND i.account_id=s.account_id
          AND i.provider_id=s.provider_id AND i.created_at<=s.created_at
          AND NOT EXISTS (
            SELECT 1 FROM iam.session newer
            WHERE newer.tenant_id=s.tenant_id AND newer.provider_id=s.provider_id
              AND newer.account_id=s.account_id
              AND newer.data->'uacLoginInfo'->>'status'='available'
              AND newer.data->'uacLoginInfo'->>'purpose'='login_info'
              AND (newer.data->>'authGeneration')::bigint>(s.data->>'authGeneration')::bigint)
        WHERE s.tenant_id=? AND s.data->'uacLoginInfo'->>'status'='available'
          AND s.data->'uacLoginInfo'->>'purpose'='login_info'
          AND s.data->>'departmentProjected' IS NULL
          AND COALESCE((s.data->>'departmentRetryAfter')::bigint,0)<=?
        ORDER BY s.created_at DESC, s.id LIMIT 50
        """,
        (rs, n) ->
            new DepartmentLogin(
                rs.getObject(1, UUID.class),
                rs.getObject(2, UUID.class),
                UUID.fromString(rs.getString(3)),
                rs.getString(4),
                rs.getLong(5),
                rs.getString(6)),
        TenantContext.require(),
        now.toEpochMilli());
  }

  int deferDepartment(UUID id, Instant after) {
    return jdbc.update(
        "UPDATE iam.session SET data=jsonb_set(data,'{departmentRetryAfter}',to_jsonb(?::bigint))"
            + " WHERE tenant_id=? AND id=? AND data->>'departmentProjected' IS NULL",
        after.toEpochMilli(),
        TenantContext.require(),
        id);
  }

  int departmentProjected(UUID id) {
    return jdbc.update(
        "UPDATE iam.session SET data=(data-'departmentRetryAfter')||'{\"departmentProjected\":true}'::jsonb"
            + " WHERE tenant_id=? AND id=? AND data->>'departmentProjected' IS NULL",
        TenantContext.require(),
        id);
  }

  List<ObjectNode> portalCsrf(String hash) {
    return jdbc.query(
        "SELECT data::text FROM iam.session WHERE tenant_id=? AND data->>'csrfHash'=? AND data->>'audience'='portal' AND data->>'revoked'='false'",
        (rs, i) -> Json.read(rs.getString(1)),
        TenantContext.require(),
        hash);
  }

  /** Fixed internal fields only; hot paths fetch the relevant binding, never the tenant table. */
  List<ObjectNode> matching(String table, String field, String value) {
    table(table);
    if (!Set.of("bindingHash", "sessionId", "uacCredentialId", "providerId", "accountId")
        .contains(field)) throw new IllegalArgumentException("Unsupported IAM lookup");
    String predicate = "data->>'" + field + "'=?";
    if (table.equals("session") && field.equals("uacCredentialId"))
      predicate = "uac_credential_id=?::uuid";
    if (Set.of("session", "login_tx", "uac_challenge", "uac_credential").contains(table)
        && field.equals("providerId")) predicate = "provider_id=?::uuid";
    return jdbc.query(
        "SELECT data::text FROM iam.\"" + table + "\" WHERE tenant_id=? AND " + predicate,
        (rs, i) -> Json.read(rs.getString(1)),
        TenantContext.require(),
        value);
  }

  List<ObjectNode> pendingDeviceCode(String code, Instant now) {
    return jdbc.query(
        "SELECT data::text FROM iam.oauth_grant WHERE tenant_id=? AND replace(data->>'userCode','-','')=?"
            + " AND data->>'kind'='device' AND data->>'status'='pending'"
            + " AND data->>'used' IS DISTINCT FROM 'true' AND data->>'revoked' IS DISTINCT FROM 'true'"
            + " AND data->>'authorizationMode' IS DISTINCT FROM 'native_tx' AND expires_at>? LIMIT 2",
        (rs, i) -> Json.read(rs.getString(1)),
        TenantContext.require(),
        code,
        java.sql.Timestamp.from(now));
  }

  ObjectNode uacCredential(String provider, String account, String hash) {
    var rows =
        jdbc.query(
            "SELECT data::text FROM iam.uac_credential WHERE tenant_id=? AND provider_id=?::uuid"
                + " AND data->>'kind'='credential' AND data->>'accountId'=? AND data->>'tokenHash'=?"
                + " AND data->>'invalid'='false' LIMIT 1",
            (rs, i) -> Json.read(rs.getString(1)),
            TenantContext.require(),
            provider,
            account,
            hash);
    return rows.isEmpty() ? null : rows.getFirst();
  }

  List<ObjectNode> uacExpiredRetries(Instant now) {
    return jdbc.query(
        "SELECT data::text FROM iam.uac_credential WHERE tenant_id=? AND data->>'invalid'='false'"
            + " AND retry_deadline<=? AND (data->>'uacCutoffUntil' IS NULL OR (data->>'uacCutoffUntil')::timestamptz<=?) ORDER BY retry_deadline,id LIMIT 50",
        (rs, i) -> Json.read(rs.getString(1)),
        TenantContext.require(),
        java.sql.Timestamp.from(now),
        java.sql.Timestamp.from(now));
  }

  /** Every table and credential/session fanout is bounded and protected by tenant RLS. */
  List<ObjectNode> uacRetirementDue(Instant now) {
    return jdbc.query(
        "SELECT data::text FROM iam.uac_credential WHERE tenant_id=?"
            + " AND data->>'kind'='credential' AND data->>'invalid'='false' AND cleanup_at<=?"
            + " ORDER BY cleanup_at,id LIMIT 50",
        (rs, i) -> Json.read(rs.getString(1)),
        TenantContext.require(),
        java.sql.Timestamp.from(now));
  }

  void deferUacRetirement(String credential, Instant next) {
    jdbc.update(
        "UPDATE iam.uac_credential SET cleanup_at=? WHERE tenant_id=? AND id=?::uuid",
        java.sql.Timestamp.from(next),
        TenantContext.require(),
        credential);
  }

  /** Every table and credential/session fanout is bounded and protected by tenant RLS. */
  int cleanUac(Instant now) {
    int deleted = 0;
    deleted +=
        jdbc.update(
            "WITH batch AS MATERIALIZED (SELECT id FROM iam.login_tx WHERE tenant_id=?"
                + " AND jsonb_exists(data,'uacPendingAccountId') AND expires_at<=?"
                + " ORDER BY expires_at,id LIMIT 50 FOR UPDATE SKIP LOCKED)"
                + " DELETE FROM iam.login_tx target USING batch WHERE target.tenant_id=? AND target.id=batch.id",
            TenantContext.require(),
            java.sql.Timestamp.from(now),
            TenantContext.require());
    for (String table : List.of("uac_challenge", "uac_navigation", "uac_suppression", "uac_job"))
      deleted +=
          jdbc.update(
              // Materialize once: a rescan of a locking LIMIT subquery can select another batch.
              "WITH batch AS MATERIALIZED (SELECT id FROM iam."
                  + table
                  + " WHERE tenant_id=? AND expires_at<=?"
                  + " ORDER BY expires_at,id LIMIT 50 FOR UPDATE SKIP LOCKED) DELETE FROM iam."
                  + table
                  + " target USING batch WHERE target.tenant_id=? AND target.id=batch.id",
              TenantContext.require(),
              java.sql.Timestamp.from(now),
              TenantContext.require());
    var retired =
        jdbc.query(
            "SELECT data::text FROM iam.uac_credential WHERE tenant_id=?"
                + " AND data->>'invalid'='true' AND expires_at<=? ORDER BY expires_at,id LIMIT 50 FOR UPDATE SKIP LOCKED",
            (rs, i) -> Json.read(rs.getString(1)),
            TenantContext.require(),
            java.sql.Timestamp.from(now));
    for (var credential : retired) {
      // Retired sessions keep audit metadata but no longer reference a deleted credential.
      jdbc.update(
          "WITH batch AS MATERIALIZED (SELECT id FROM iam.session WHERE tenant_id=?"
              + " AND uac_credential_id=?::uuid AND data->>'revoked'='true' ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED)"
              + " UPDATE iam.session target SET data=target.data-'uacCredentialId'-'uacSessionBinding'"
              + " FROM batch WHERE target.tenant_id=? AND target.id=batch.id",
          TenantContext.require(),
          credential.path("id").asString(),
          TenantContext.require());
      deleted +=
          jdbc.update(
              "DELETE FROM iam.uac_credential c WHERE c.tenant_id=? AND c.id=?::uuid"
                  + " AND NOT EXISTS(SELECT 1 FROM iam.session s WHERE s.tenant_id=c.tenant_id AND s.uac_credential_id=c.id)",
              TenantContext.require(),
              credential.path("id").asString());
    }
    return deleted;
  }

  void uacTenant() {
    jdbc.update(
        "INSERT INTO iam.uac_work_tenant(tenant_id) VALUES (?) ON CONFLICT DO NOTHING",
        TenantContext.require());
  }

  List<UUID> uacTenants(UUID after) {
    return jdbc.query(
        "SELECT tenant_id FROM iam.uac_work_tenant WHERE (?::uuid IS NULL OR tenant_id>?) ORDER BY tenant_id LIMIT 50",
        (rs, i) -> rs.getObject(1, UUID.class),
        after,
        after);
  }

  List<ObjectNode> uacDue(Instant now) {
    return jdbc.query(
        "SELECT data::text FROM iam.uac_job WHERE tenant_id=? AND data->>'done' IS DISTINCT FROM 'true' AND next_at<=? AND (lease_until IS NULL OR lease_until<=?) ORDER BY next_at,id LIMIT 50",
        (rs, i) -> Json.read(rs.getString(1)),
        TenantContext.require(),
        java.sql.Timestamp.from(now),
        java.sql.Timestamp.from(now));
  }

  // Always include the job that acquired the lease. The remaining slots prioritize sources
  // reaching their first deadline before suspended sources whose next probe is due.
  List<ObjectNode> uacDueSessions(String credential, String source, Instant now) {
    return jdbc.query(
        "SELECT data::text FROM iam.session WHERE tenant_id=? AND uac_credential_id=? AND data->>'revoked'='false'"
            + " AND (data->>'nextRevalidateAt')::timestamptz<=?"
            + " AND (data->>'uacRecoveryProbeAt' IS NULL OR (data->>'uacRecoveryProbeAt')::timestamptz<=?)"
            + " ORDER BY CASE WHEN id=? THEN 0 WHEN data->>'uacRecoveryProbeAt' IS NULL THEN 1 ELSE 2 END,"
            + " COALESCE(data->>'uacRecoveryProbeAt',data->>'nextRevalidateAt')::timestamptz,id LIMIT 50",
        (rs, i) -> Json.read(rs.getString(1)),
        TenantContext.require(),
        UUID.fromString(credential),
        java.sql.Timestamp.from(now),
        java.sql.Timestamp.from(now),
        UUID.fromString(source));
  }

  private final ThreadLocal<List<Runnable>> postReleaseCallbacks = new ThreadLocal<>();

  /**
   * Registers a best-effort callback to run after the outer JDBC connection has been returned to
   * HikariCP. When owned by {@link #tx}, runs synchronously right after {@link
   * TransactionTemplate#execute} completes; when invoked from an external transaction's {@code
   * afterCompletion} while the connection is still bound to this thread, dispatches off-thread so
   * the caller can release its connection without deadlocking a saturated pool.
   */
  void afterConnectionReleased(Runnable action) {
    List<Runnable> callbacks = postReleaseCallbacks.get();
    if (callbacks != null) {
      callbacks.add(action);
      return;
    }
    var dataSource = jdbc.getDataSource();
    if (dataSource != null
        && org.springframework.transaction.support.TransactionSynchronizationManager.hasResource(
            dataSource)) {
      Thread.ofVirtual().name("iam-post-tx").start(action);
      return;
    }
    action.run();
  }

  public <T> T tx(Supplier<T> work) {
    TenantContext.require();
    TenantTransactionManager.verifyTransactionTenant();
    if (postReleaseCallbacks.get() != null
        || org.springframework.transaction.support.TransactionSynchronizationManager
            .isActualTransactionActive()) {
      return transactions.execute(s -> work.get());
    }
    List<Runnable> callbacks = new ArrayList<>();
    postReleaseCallbacks.set(callbacks);
    try {
      return transactions.execute(s -> work.get());
    } finally {
      postReleaseCallbacks.remove();
      for (Runnable callback : callbacks) {
        callback.run();
      }
    }
  }

  /** An explicit response owner, never a transaction synchronization callback. */
  <T> T responseTx(SessionKv projection, Supplier<T> work) {
    if (responseProjections.isBound()) return tx(work);
    requireTransactionReleased();
    var hashes = new LinkedHashSet<String>();
    // Unbind before Spring invokes commit/completion callbacks: those still hold resources,
    // but must never impersonate nested business work inside an owned response.
    T result = tx(() -> ScopedValue.where(responseProjections, hashes).call(work::get));
    requireTransactionReleased();
    projection.awaitProjected(hashes);
    return result;
  }

  // A response that waits for another transaction must own its transaction boundary. Even an
  // afterCompletion callback can still own the connection until Spring finishes cleanup.
  void requireTransactionReleased() {
    var dataSource = jdbc.getDataSource();
    if (org.springframework.transaction.support.TransactionSynchronizationManager
            .isActualTransactionActive()
        || org.springframework.transaction.support.TransactionSynchronizationManager
            .isSynchronizationActive()
        || (dataSource != null
            && org.springframework.transaction.support.TransactionSynchronizationManager
                .hasResource(dataSource)))
      throw new auriga.common.error.AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
  }

  public <T> T tenant(UUID tenant, Supplier<T> work) {
    return TenantContext.call(tenant, () -> tx(work));
  }

  public <T> T isolated(UUID tenant, Supplier<T> work) {
    TransactionTemplate isolated = new TransactionTemplate(transactions.getTransactionManager());
    isolated.setPropagationBehavior(
        org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    return TenantContext.call(tenant, () -> isolated.execute(s -> work.get()));
  }

  void enqueueSessionProjection(String hash, Instant now) {
    TenantTransactionManager.verifyTransactionTenant();
    if (!org.springframework.transaction.support.TransactionSynchronizationManager
        .isActualTransactionActive())
      throw new IllegalStateException("Session projection requires a transaction");
    UUID tenant = TenantContext.require();
    if (responseProjections.isBound()) responseProjections.get().add(hash);
    jdbc.update(
        "INSERT INTO iam.session_projection_tenant(tenant_id) VALUES (?) ON CONFLICT DO NOTHING",
        tenant);
    jdbc.update(
        "INSERT INTO iam.session_projection(id,tenant_id,cookie_hash,next_attempt_at) VALUES (?,?,?,?)"
            + " ON CONFLICT (tenant_id,cookie_hash) DO UPDATE SET attempts=0,next_attempt_at=excluded.next_attempt_at",
        UuidV7.next(),
        tenant,
        hash,
        java.sql.Timestamp.from(now));
  }

  // This directory contains infrastructure tenant IDs only; never read session data outside RLS.
  List<UUID> sessionProjectionTenants(UUID after, int limit) {
    return jdbc.query(
        "SELECT tenant_id FROM iam.session_projection_tenant WHERE (?::uuid IS NULL OR tenant_id>?) ORDER BY tenant_id LIMIT ?",
        (rs, i) -> rs.getObject(1, UUID.class),
        after,
        after,
        limit);
  }

  record SessionProjection(UUID id, String hash, int attempts) {}

  SessionProjection claimSessionProjection(Instant now) {
    var rows =
        jdbc.query(
            "SELECT id,cookie_hash,attempts FROM iam.session_projection WHERE tenant_id=? AND next_attempt_at<=?"
                + " ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED",
            (rs, i) ->
                new SessionProjection(rs.getObject(1, UUID.class), rs.getString(2), rs.getInt(3)),
            TenantContext.require(),
            java.sql.Timestamp.from(now));
    return rows.isEmpty() ? null : rows.getFirst();
  }

  SessionProjection claimSessionProjection(String hash, Instant now) {
    var rows =
        jdbc.query(
            "SELECT id,cookie_hash,attempts FROM iam.session_projection WHERE tenant_id=? AND cookie_hash=? AND next_attempt_at<=? FOR UPDATE SKIP LOCKED",
            (rs, i) ->
                new SessionProjection(rs.getObject(1, UUID.class), rs.getString(2), rs.getInt(3)),
            TenantContext.require(),
            hash,
            java.sql.Timestamp.from(now));
    return rows.isEmpty() ? null : rows.getFirst();
  }

  boolean sessionProjectionPending(String hash) {
    return Boolean.TRUE.equals(
        jdbc.queryForObject(
            "SELECT EXISTS(SELECT 1 FROM iam.session_projection WHERE tenant_id=? AND cookie_hash=?)",
            Boolean.class,
            TenantContext.require(),
            hash));
  }

  void completeSessionProjection(UUID id) {
    jdbc.update(
        "DELETE FROM iam.session_projection WHERE tenant_id=? AND id=?",
        TenantContext.require(),
        id);
  }

  void retrySessionProjection(SessionProjection row, Instant next) {
    jdbc.update(
        "UPDATE iam.session_projection SET attempts=LEAST(attempts+1,30),next_attempt_at=? WHERE tenant_id=? AND id=?",
        java.sql.Timestamp.from(next),
        TenantContext.require(),
        row.id());
  }

  private String table(String table) {
    if (!TABLES.contains(table)) throw new IllegalArgumentException("Unknown IAM table");
    return "iam.\"" + table + "\"";
  }

  public ObjectNode insert(String table, String lookup, ObjectNode data, Instant expires) {
    UUID id = lookup.matches("[0-9a-fA-F-]{36}") ? UUID.fromString(lookup) : UuidV7.next();
    data.put("id", id.toString());
    jdbc.update(
        "INSERT INTO "
            + table(table)
            + " (id,tenant_id,lookup_key,data,expires_at) VALUES (?,?,?,?::jsonb,?)",
        id,
        TenantContext.require(),
        lookup,
        data.toString(),
        expires == null ? null : java.sql.Timestamp.from(expires));
    return data;
  }

  public ObjectNode get(String table, String lookup, boolean lock) {
    var rows =
        jdbc.query(
            "SELECT data::text FROM "
                + table(table)
                + " WHERE tenant_id=? AND lookup_key=?"
                + (lock ? " FOR UPDATE" : ""),
            (rs, i) -> Json.read(rs.getString(1)),
            TenantContext.require(),
            lookup);
    return rows.isEmpty() ? null : rows.getFirst();
  }

  public List<ObjectNode> all(String table) {
    return jdbc.query(
        "SELECT data::text FROM " + table(table) + " WHERE tenant_id=?",
        (rs, i) -> Json.read(rs.getString(1)),
        TenantContext.require());
  }

  public ObjectNode byId(String table, String id, boolean lock) {
    if (id == null || !id.matches("[0-9a-fA-F-]{36}")) return null;
    var rows =
        jdbc.query(
            "SELECT data::text FROM "
                + table(table)
                + " WHERE tenant_id=? AND id=?"
                + (lock ? " FOR UPDATE" : ""),
            (rs, i) -> Json.read(rs.getString(1)),
            TenantContext.require(),
            UUID.fromString(id));
    return rows.isEmpty() ? null : rows.getFirst();
  }

  public void save(String table, ObjectNode data) {
    jdbc.update(
        "UPDATE " + table(table) + " SET data=?::jsonb WHERE tenant_id=? AND id=?",
        data.toString(),
        TenantContext.require(),
        UUID.fromString(data.path("id").asString()));
  }

  public <T> T atomic(Supplier<T> work) {
    TransactionTemplate nested = new TransactionTemplate(transactions.getTransactionManager());
    nested.setPropagationBehavior(
        org.springframework.transaction.TransactionDefinition.PROPAGATION_NESTED);
    return nested.execute(s -> work.get());
  }

  public void delete(String table, String lookup) {
    jdbc.update(
        "DELETE FROM " + table(table) + " WHERE tenant_id=? AND lookup_key=?",
        TenantContext.require(),
        lookup);
  }

  public void lock(String namespace) {
    jdbc.queryForObject(
        "SELECT pg_advisory_xact_lock(hashtextextended(?,0)) IS NULL",
        Boolean.class,
        TenantContext.require() + ":" + namespace);
  }

  boolean hasUacCaseVariant(String provider, String employee) {
    String lookup = provider + ":" + employee;
    return Boolean.TRUE.equals(
        jdbc.queryForObject(
            "SELECT EXISTS (SELECT 1 FROM iam.\"identity\" WHERE tenant_id=? AND starts_with(lookup_key,?)"
                + " AND lookup_key<>? AND translate(lookup_key,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz')=?)",
            Boolean.class,
            TenantContext.require(),
            provider + ":",
            lookup,
            auriga.iam.api.UacEmployee.asciiFold(lookup)));
  }

  public void limit(String key, Instant now, int maximum) {
    // Authentication failures must not roll back their own attempt counter.
    isolated(
        TenantContext.require(),
        () -> {
          String bucket = Secrets.hash(key) + ":" + now.getEpochSecond() / 300;
          lock(bucket);
          ObjectNode counter = get("rate_limit", bucket, true);
          if (counter == null)
            insert("rate_limit", bucket, Json.object("count", 1), now.plusSeconds(600));
          else {
            IamError.require(counter.path("count").asInt() < maximum, "rate_limited", 429);
            counter.put("count", counter.path("count").asInt() + 1);
            save("rate_limit", counter);
          }
          return null;
        });
  }
}
