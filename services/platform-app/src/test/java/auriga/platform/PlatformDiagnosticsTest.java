package auriga.platform;

import static org.junit.jupiter.api.Assertions.*;

import auriga.common.context.TenantContext;
import auriga.platform.PlatformDiagnostics.Sampler;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

class PlatformDiagnosticsTest {
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private final UUID tenant = UUID.randomUUID();
  private final Instant now = Instant.parse("2026-12-12T00:00:00Z");
  private final Map<String, String> observed = new HashMap<>();
  private final ObjectNode credentials = JSON.createObjectNode();
  private final ObjectNode entries = JSON.createObjectNode();
  private final ObjectNode runtime = JSON.createObjectNode().put("tenantId", tenant.toString());

  private void sample() {
    sample(now.minusSeconds(120));
  }

  private void sample(Instant startedAt) {
    observed.clear();
    try (var monitor =
        new Sampler(
            tenant,
            (id, source, subject, severity, active) -> {
              assertEquals(tenant, id);
              assertTrue(TenantContext.current().isEmpty());
              observed.put(source + "/" + subject, active ? severity : "resolved");
            },
            Clock.fixed(now, ZoneOffset.UTC),
            startedAt,
            () -> {
              assertEquals(tenant, TenantContext.require());
              return credentials;
            },
            () -> {
              assertEquals(tenant, TenantContext.require());
              return entries;
            },
            () -> runtime)) {
      monitor.sample();
    }
  }

  @Test
  void suppressesOnlyColdStartEntryFailuresUsingObservationTime() {
    var probe =
        entries.putObject("portalProbe").put("checkedAt", now.toString()).put("state", "timeout");
    sample(now.minusSeconds(10));
    assertTrue(observed.isEmpty());
    probe.put("state", "reachable");
    sample(now.minusSeconds(10));
    assertEquals(Map.of("upstream_failed/entry:portal", "resolved"), observed);
    probe.put("state", "certificate_expired");
    sample(now.minusSeconds(10));
    assertEquals(Map.of("credential_expiring/certificate:portal", "critical"), observed);
    var started = now.minusSeconds(70);
    probe.put("state", "http_error").put("checkedAt", started.plusSeconds(59).toString());
    sample(started);
    assertTrue(observed.isEmpty());
    probe.put("checkedAt", started.plusSeconds(60).toString());
    sample(started);
    assertEquals(Map.of("upstream_failed/entry:portal", "critical"), observed);
  }

  @Test
  void probeFailureRecoveryAndCertificateExpiryAreIndependent() {
    var probe =
        entries.putObject("adminProbe").put("state", "timeout").put("checkedAt", now.toString());
    sample();
    assertEquals(Map.of("upstream_failed/entry:admin", "critical"), observed);
    probe.put("state", "reachable").put("expiresAt", now.plus(Duration.ofDays(30)).toString());
    sample();
    assertEquals("resolved", observed.get("upstream_failed/entry:admin"));
    assertEquals("warning", observed.get("credential_expiring/certificate:admin"));
    probe.put("state", "certificate_expired").remove("expiresAt");
    sample();
    assertEquals("critical", observed.get("credential_expiring/certificate:admin"));
    assertEquals("critical", observed.get("upstream_failed/entry:admin"));
    probe.put("state", "tls_error");
    sample();
    assertEquals(Map.of("upstream_failed/entry:admin", "critical"), observed);
    probe.put("state", "reachable").put("expiresAt", now.plus(Duration.ofDays(31)).toString());
    sample();
    assertEquals("resolved", observed.get("credential_expiring/certificate:admin"));
    probe.put("checkedAt", now.minusSeconds(301).toString());
    sample();
    assertTrue(observed.isEmpty());
  }

  @Test
  void missingOrMalformedValidityNeverResolvesCredentialAlarm() {
    var credential =
        credentials
            .putArray("items")
            .addObject()
            .put("type", "keyset")
            .put("source", "source")
            .put("id", "opaque-id")
            .put("status", "active");
    String id = "credential_expiring/credential:" + Sampler.digest("keyset\nsource\nopaque-id");
    sample();
    assertTrue(observed.isEmpty());
    credential.put("expiresAt", now.plusSeconds(1).toString());
    sample();
    assertEquals(Map.of(id, "warning"), observed);
    credential.put("expiresAt", now.toString());
    sample();
    assertEquals("critical", observed.get(id));
    credential.put("expiresAt", "?");
    sample();
    assertTrue(observed.isEmpty());
    credential.put("expiresAt", now.plus(Duration.ofDays(8)).toString());
    sample();
    assertEquals("resolved", observed.get(id));
    credential.put("status", "revoked").remove("expiresAt");
    sample();
    assertEquals("resolved", observed.get(id));
  }

  @Test
  void dailyServiceTokenWarnsNearExpiryThenResolvesOnReissueAndCanWarnAgain() {
    var token =
        credentials
            .putArray("items")
            .addObject()
            .put("type", "service")
            .put("id", "service:admin")
            .put("source", "iam-service-issuance")
            .put("status", "active");
    String id =
        "credential_expiring/credential:"
            + Sampler.digest("service\niam-service-issuance\nservice:admin");
    var duration = Duration.ofDays(1);
    var threshold = duration.dividedBy(10);
    token.put("expiresAt", now.plus(duration).toString());
    sample();
    assertEquals(Map.of(id, "resolved"), observed);
    token.put("expiresAt", now.plus(threshold).toString());
    sample();
    assertEquals(Map.of(id, "warning"), observed);
    token.put("issuedAt", now.toString()).put("expiresAt", now.plus(duration).toString());
    sample();
    assertEquals(Map.of(id, "resolved"), observed);
    token
        .put("issuedAt", now.minus(duration).plus(threshold).toString())
        .put("expiresAt", now.plus(threshold).toString());
    sample();
    assertEquals(Map.of(id, "warning"), observed);
    token.put("issuedAt", now.minus(duration).toString()).put("expiresAt", now.toString());
    sample();
    assertEquals(Map.of(id, "critical"), observed);
    token
        .put("issuedAt", now.plus(duration).toString())
        .put("expiresAt", now.plus(duration).toString());
    sample();
    assertTrue(observed.isEmpty());
  }

  @Test
  void retainedSigningKeysAreNeverExpiryAlarmsEvenAfterVerificationGrace() {
    var key =
        credentials
            .putArray("items")
            .addObject()
            .put("type", "signing")
            .put("id", "rotated")
            .put("status", "retiring")
            .put("expiresAt", now.plusSeconds(360).toString());
    String id = "credential_expiring/credential:" + Sampler.digest("signing\n\nrotated");
    sample();
    assertEquals(Map.of(id, "resolved"), observed);
    key.put("status", "expired").put("expiresAt", now.minusSeconds(1).toString());
    sample();
    assertEquals(Map.of(id, "resolved"), observed);
  }

  @Test
  void actualLifetimeCapsNoticesAndLongLivedCredentialsKeepSevenDayLimit() {
    var item =
        credentials
            .putArray("items")
            .addObject()
            .put("type", "keyset")
            .put("source", "panel-manifest")
            .put("id", "manifest")
            .put("status", "active");
    String id =
        "credential_expiring/credential:" + Sampler.digest("keyset\npanel-manifest\nmanifest");
    item.put("issuedAt", now.toString()).put("expiresAt", now.plusSeconds(600).toString());
    sample();
    assertEquals(Map.of(id, "resolved"), observed);
    item.put("issuedAt", now.minusSeconds(540).toString())
        .put("expiresAt", now.plusSeconds(60).toString());
    sample();
    assertEquals(Map.of(id, "warning"), observed);
    item.put("issuedAt", now.minus(Duration.ofDays(355)).toString())
        .put("expiresAt", now.plus(Duration.ofDays(8)).toString());
    sample();
    assertEquals(Map.of(id, "resolved"), observed);
    item.put("expiresAt", now.plus(Duration.ofDays(7)).toString());
    sample();
    assertEquals(Map.of(id, "warning"), observed);
    item.put("status", "retiring");
    sample();
    assertEquals(Map.of(id, "resolved"), observed);
  }

  @Test
  void onlyFreshMatchingReportsAffectServiceAndDiskAlarms() {
    var report =
        runtime
            .putObject("inventory")
            .put("reportedAt", now.toString())
            .put("freeMiB", 96)
            .put("minFreeMiB", 100);
    String service = Sampler.digest("svc");
    var item =
        report
            .putArray("items")
            .addObject()
            .put("state", "running")
            .put("name", "svc")
            .put("healthRef", service)
            .put("health", "unhealthy");
    sample();
    assertEquals("critical", observed.get("disk_low/backup:storage"));
    assertEquals("critical", observed.get("upstream_failed/container:" + service));
    item.put("health", "starting");
    report.remove("freeMiB");
    sample();
    assertEquals(Map.of("upstream_failed/runtime:report", "resolved"), observed);
    item.put("health", "healthy");
    report.put("freeMiB", 100).put("reportedAt", now.minusSeconds(181).toString());
    sample();
    assertEquals(Map.of("upstream_failed/runtime:report", "warning"), observed);
    report.put("reportedAt", now.toString());
    sample();
    assertEquals("resolved", observed.get("disk_low/backup:storage"));
    assertEquals("resolved", observed.get("upstream_failed/container:" + service));
    runtime.put("tenantId", UUID.randomUUID().toString());
    sample();
    assertTrue(observed.isEmpty());
  }
}
