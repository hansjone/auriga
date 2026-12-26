package auriga.platform;

import static org.junit.jupiter.api.Assertions.*;

import auriga.common.context.TenantContext;
import auriga.common.persistence.TenantTransactionManager;
import auriga.iam.api.M3PermissionCatalog;
import auriga.ops.OpsModuleConfiguration;
import auriga.ops.api.OpsSignals;
import auriga.testsupport.PostgresExtension;
import java.util.*;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

@ExtendWith(PostgresExtension.class)
class PlatformOpsConfigurationTest {
  @Test
  void separateRolesMigrationsAndFailClosedKeyInCombinedAssembly() {
    var roles =
        PostgresExtension.serviceRoles(
            PlatformOpsConfigurationTest.class, "platform_ops_owner", "platform_ops_app", "ops");
    new ApplicationContextRunner()
        .withUserConfiguration(PlatformOpsConfiguration.class, OpsModuleConfiguration.class)
        .withPropertyValues(
            "auriga.platform.combined=true",
            "auriga.services.ops.enabled=true",
            "auriga.platform.ops.jdbc-url="
                + PostgresExtension.database(PlatformOpsConfigurationTest.class)
                    .jdbcUrl()
                    .split("\\?")[0],
            "auriga.platform.ops.username=" + roles.runtime().role(),
            "auriga.platform.ops.password=",
            "auriga.platform.ops.migration-username=" + roles.owner().role(),
            "auriga.platform.ops.migration-password=")
        .run(
            ctx -> {
              assertNull(ctx.getStartupFailure());
              var ds = ctx.getBean("opsDataSource", DataSource.class);
              var jdbc = new JdbcTemplate(ds);
              assertEquals(
                  "platform_ops_app", jdbc.queryForObject("SELECT current_user", String.class));
              assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM ops.alert", Integer.class));
              var t = UUID.randomUUID();
              ctx.getBean(OpsSignals.class).observe(t, "iam_uac", "provider-a", "critical", true);
              var tx =
                  new TransactionTemplate(
                      ctx.getBean("opsTransactionManager", TenantTransactionManager.class));
              TenantContext.run(
                  t,
                  () ->
                      tx.execute(
                          s -> {
                            assertEquals(
                                1,
                                jdbc.queryForObject(
                                    "SELECT count(*) FROM ops.alert", Integer.class));
                            return null;
                          }));
              TenantContext.run(
                  UUID.randomUUID(),
                  () ->
                      tx.execute(
                          s -> {
                            assertEquals(
                                0,
                                jdbc.queryForObject(
                                    "SELECT count(*) FROM ops.alert", Integer.class));
                            return null;
                          }));
              var entries =
                  tools.jackson.databind.json.JsonMapper.builder().build().createObjectNode();
              var probe =
                  entries
                      .putObject("portalProbe")
                      .put("checkedAt", java.time.Instant.now().toString())
                      .put("state", "timeout");
              try (var monitor =
                  new PlatformDiagnostics.Sampler(
                      t,
                      ctx.getBean(OpsSignals.class),
                      java.time.Clock.systemUTC(),
                      java.time.Instant.now().minusSeconds(120),
                      () -> entries,
                      () -> entries,
                      () -> null)) {
                monitor.sample();
                monitor.sample();
                TenantContext.run(
                    t,
                    () ->
                        tx.executeWithoutResult(
                            s ->
                                assertEquals(
                                    1,
                                    jdbc.queryForObject(
                                        "SELECT count(*) FROM ops.alert WHERE source='upstream_failed' AND subject='entry:portal' AND resolved_at IS NULL",
                                        Integer.class))));
                probe.put("state", "reachable");
                monitor.sample();
                TenantContext.run(
                    t,
                    () ->
                        tx.executeWithoutResult(
                            s ->
                                assertEquals(
                                    1,
                                    jdbc.queryForObject(
                                        "SELECT count(*) FROM ops.alert WHERE source='upstream_failed' AND subject='entry:portal' AND resolved_at IS NOT NULL",
                                        Integer.class))));
                var now = java.time.Instant.now();
                var token =
                    entries
                        .putArray("items")
                        .addObject()
                        .put("type", "service")
                        .put("source", "iam-service-issuance")
                        .put("id", "service:qa")
                        .put("status", "active")
                        .put("issuedAt", now.minusSeconds(86400 - 600).toString())
                        .put("expiresAt", now.plusSeconds(600).toString());
                monitor.sample();
                monitor.sample();
                token
                    .put("issuedAt", now.toString())
                    .put("expiresAt", now.plusSeconds(86400).toString());
                monitor.sample();
                token
                    .put("issuedAt", now.minusSeconds(86400 - 600).toString())
                    .put("expiresAt", now.plusSeconds(600).toString());
                monitor.sample();
                TenantContext.run(
                    t,
                    () ->
                        tx.executeWithoutResult(
                            s -> {
                              assertEquals(
                                  1,
                                  jdbc.queryForObject(
                                      "SELECT count(*) FROM ops.alert WHERE source='credential_expiring' AND resolved_at IS NOT NULL",
                                      Integer.class));
                              assertEquals(
                                  1,
                                  jdbc.queryForObject(
                                      "SELECT count(*) FROM ops.alert WHERE source='credential_expiring' AND resolved_at IS NULL",
                                      Integer.class));
                            }));
              }
              assertFalse(ctx.containsBean("opsNodeSignals"));
              assertFalse(ctx.containsBean("opsInstanceEvents"));
              assertFalse(ctx.containsBean("opsInstanceConsumer"));
              assertNotNull(ctx.getBean("opsDeliveryWorker"));
            });
  }

  @Test
  void grantsOnlyAdministrativeBuiltinRoles() {
    var expected =
        Set.of(
            "ops.alerts.read",
            "ops.alerts.write",
            "ops.notifications.read",
            "ops.notifications.write");
    assertTrue(M3PermissionCatalog.forRole("owner").containsAll(expected));
    assertTrue(M3PermissionCatalog.forRole("admin").containsAll(expected));
    assertTrue(Collections.disjoint(M3PermissionCatalog.forRole("member"), expected));
    expected.forEach(p -> assertTrue(M3PermissionCatalog.adminOnly(p)));
  }

  @Test
  void enabledWithoutOwnDatabaseFailsStartup() {
    new ApplicationContextRunner()
        .withUserConfiguration(PlatformOpsConfiguration.class, OpsModuleConfiguration.class)
        .withPropertyValues("auriga.platform.combined=true", "auriga.services.ops.enabled=true")
        .run(ctx -> assertNotNull(ctx.getStartupFailure()));
  }
}
