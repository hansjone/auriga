package auriga.platform;

import auriga.common.context.TenantContext;
import auriga.iam.CredentialInventory;
import auriga.iam.IamStore;
import auriga.iam.api.CredentialInstallationScope;
import auriga.iam.api.CredentialMetadataSource;
import auriga.ops.api.OpsSignals;
import auriga.ops.runtime.OpsRuntimeStore;
import auriga.org.OrgService;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.*;
import java.time.format.DateTimeParseException;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Supplier;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.*;
import org.springframework.context.annotation.*;
import tools.jackson.databind.JsonNode;

/** Only the configured installation tenant owns deployment diagnostics. No generic ingest API. */
@Configuration(proxyBeanMethods = false)
@ConditionalOnExpression(
    "${auriga.platform.combined:false} && ${auriga.services.ops.enabled:false} && ${auriga.services.iam.enabled:true}")
@ConditionalOnProperty(prefix = "auriga.iam", name = "issuer")
class PlatformDiagnostics {
  @Bean(initMethod = "start", destroyMethod = "close")
  Sampler installationDiagnostics(
      CredentialInstallationScope installation,
      OpsSignals ops,
      Clock clock,
      IamStore iam,
      ObjectProvider<CredentialMetadataSource> sources,
      ObjectProvider<OrgService> org,
      ObjectProvider<OpsRuntimeStore> store) {
    var credentials =
        new CredentialInventory(iam, clock, () -> sources.orderedStream().toList(), installation);
    return new Sampler(
        installation.tenant(),
        ops,
        clock,
        clock.instant(),
        () -> credentials.list(null, null, false),
        () -> org.getIfAvailable() == null ? null : org.getObject().securityEntries(),
        () -> store.getIfAvailable() == null ? null : store.getObject().read());
  }

  static final class Sampler implements AutoCloseable {
    private final UUID tenant;
    private final OpsSignals ops;
    private final Clock clock;
    private final Instant entryFailuresFrom;
    private final Supplier<JsonNode> credentials;
    private final Supplier<JsonNode> entries;
    private final Supplier<JsonNode> runtime;
    private final ScheduledExecutorService executor =
        Executors.newSingleThreadScheduledExecutor(
            Thread.ofVirtual().name("ops-installation-diagnostics").factory());

    Sampler(
        UUID tenant,
        OpsSignals ops,
        Clock clock,
        Instant startedAt,
        Supplier<JsonNode> credentials,
        Supplier<JsonNode> entries,
        Supplier<JsonNode> runtime) {
      this.tenant = tenant;
      this.ops = ops;
      this.clock = clock;
      this.entryFailuresFrom = startedAt.plusSeconds(60);
      this.credentials = credentials;
      this.entries = entries;
      this.runtime = runtime;
    }

    public void start() {
      executor.scheduleWithFixedDelay(this::sample, 10, 60, TimeUnit.SECONDS);
    }

    @Override
    public void close() {
      executor.shutdownNow();
    }

    void sample() {
      // Finish all source transactions before entering the Ops role. Unknown is never recovery.
      attempt(() -> inspectEntries(TenantContext.call(tenant, entries::get)));
      attempt(() -> inspectCredentials(TenantContext.call(tenant, credentials::get)));
      attempt(() -> inspectRuntime(runtime.get()));
    }

    private static void attempt(Runnable work) {
      try {
        work.run();
      } catch (RuntimeException unavailable) {
        System.getLogger(PlatformDiagnostics.class.getName())
            .log(System.Logger.Level.WARNING, "Installation diagnostic sample unavailable");
      }
    }

    private void inspectEntries(JsonNode snapshot) {
      if (snapshot == null) return;
      for (var name : List.of("portal", "admin")) {
        var probe = snapshot.path(name + "Probe");
        Instant now = clock.instant();
        Instant checked = time(probe, "checkedAt");
        if (checked == null
            || checked.isBefore(now.minusSeconds(300))
            || checked.isAfter(now.plusSeconds(30))) continue;
        String state = probe.path("state").asString("");
        boolean expired = state.equals("certificate_expired");
        boolean reachable = state.equals("reachable");
        if (!expired
            && !reachable
            && !Set.of("timeout", "tls_error", "unreachable", "http_error").contains(state))
          continue;
        // Edge may start after the platform. A later poll must not replay a cold-start failure.
        if (reachable || !checked.isBefore(entryFailuresFrom))
          ops.observe(tenant, "upstream_failed", "entry:" + name, "critical", !reachable);
        Instant expiry = time(probe, "expiresAt");
        if (expired) {
          ops.observe(tenant, "credential_expiring", "certificate:" + name, "critical", true);
        } else if (expiry != null && (reachable || state.equals("http_error"))) {
          expired = !expiry.isAfter(now);
          ops.observe(
              tenant,
              "credential_expiring",
              "certificate:" + name,
              expired ? "critical" : "warning",
              expired || !expiry.isAfter(now.plus(Duration.ofDays(30))));
        }
      }
    }

    private void inspectCredentials(JsonNode snapshot) {
      for (var item : snapshot.path("items")) {
        String id = item.path("id").asString("");
        String type = item.path("type").asString("");
        String status = item.path("status").asString("");
        if (id.isBlank()
            || type.isBlank()
            || !Set.of("active", "next", "retiring", "expired", "revoked").contains(status))
          continue;
        String source = item.path("source").asString("");
        String subject = "credential:" + digest(type + "\n" + source + "\n" + id);
        // IAM signing rows expose retainUntil as expiresAt, even after the key has retired.
        // This is a verification grace period, never the deadline of a live signing credential.
        if (status.equals("retiring")
            || status.equals("revoked")
            || type.equals("signing") && source.isEmpty()) {
          ops.observe(tenant, "credential_expiring", subject, "warning", false);
          continue;
        }
        Instant expiry = time(item, "expiresAt");
        if (expiry == null) continue;
        Instant now = clock.instant();
        boolean expired = status.equals("expired") || !expiry.isAfter(now);
        Duration window = Duration.ofDays(7);
        if (item.hasNonNull("issuedAt")) {
          Instant issued = time(item, "issuedAt");
          if (issued == null || !issued.isBefore(expiry)) {
            if (expired) ops.observe(tenant, "credential_expiring", subject, "critical", true);
            continue;
          }
          var tenth = Duration.between(issued, expiry).dividedBy(10);
          if (tenth.compareTo(window) < 0) window = tenth;
        } else if (type.equals("service")) {
          window =
              Duration.ofSeconds(auriga.iam.TokenService.INTERNAL_SERVICE_TTL_SECONDS)
                  .dividedBy(10);
        }
        ops.observe(
            tenant,
            "credential_expiring",
            subject,
            expired ? "critical" : "warning",
            expired || !expiry.isAfter(now.plus(window)));
      }
    }

    private void inspectRuntime(JsonNode state) {
      if (state == null || !tenant.toString().equals(state.path("tenantId").asString(""))) return;
      JsonNode report = state.path("inventory");
      Instant seen = time(report, "reportedAt");
      if (seen == null) return;
      Instant now = clock.instant();
      boolean stale = seen.isBefore(now.minusSeconds(180)) || seen.isAfter(now.plusSeconds(30));
      ops.observe(tenant, "upstream_failed", "runtime:report", "warning", stale);
      if (stale) return;
      long free = report.path("freeMiB").asLong(-1);
      long minimum = report.path("minFreeMiB").asLong(-1);
      if (report.path("freeMiB").isIntegralNumber()
          && report.path("minFreeMiB").isIntegralNumber()
          && free >= 0
          && minimum > 0)
        ops.observe(tenant, "disk_low", "backup:storage", "critical", free < minimum);
      for (var item : report.path("items")) {
        String name = item.path("name").asString("");
        String ref = item.path("healthRef").asString("");
        String health = item.path("health").asString("");
        if (!name.isBlank()
            && ref.equals(digest(name))
            && item.path("state").asString("").equals("running")
            && Set.of("healthy", "unhealthy").contains(health))
          ops.observe(
              tenant,
              "upstream_failed",
              "container:" + ref,
              "critical",
              health.equals("unhealthy"));
      }
    }

    private static Instant time(JsonNode item, String field) {
      try {
        return Instant.parse(item.path(field).asString(""));
      } catch (DateTimeParseException invalid) {
        return null;
      }
    }

    static String digest(String identity) {
      try {
        return HexFormat.of()
            .formatHex(
                MessageDigest.getInstance("SHA-256")
                    .digest(identity.getBytes(StandardCharsets.UTF_8)),
                0,
                12);
      } catch (NoSuchAlgorithmException impossible) {
        throw new IllegalStateException(impossible);
      }
    }
  }
}
