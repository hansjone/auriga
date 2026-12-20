package auriga.platform;

import static org.awaitility.Awaitility.await;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.mock;

import auriga.common.context.TenantContext;
import auriga.common.events.*;
import auriga.common.observability.EventMetrics;
import auriga.common.persistence.TenantTransactionManager;
import auriga.org.OrgService;
import auriga.resource.app.CatalogEvents;
import auriga.testsupport.NatsExtension;
import auriga.testsupport.PostgresExtension;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import io.nats.client.Connection;
import java.time.*;
import java.util.*;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/** The member catalog must publish even when no workspace or scheduler is installed. */
@ExtendWith({PostgresExtension.class, NatsExtension.class})
class PlatformResourceOutboxIntegrationTest {
  private static final String EVENT = "resource.catalog_version_published";

  @Test
  void publishesOnlyCommittedVersionsWithoutAWorkspace() throws Exception {
    var roles =
        PostgresExtension.serviceRoles(getClass(), "resource_owner", "resource_app", "resource");
    String url = PostgresExtension.database(getClass()).jdbcUrl().split("\\?")[0];
    var env = new MockEnvironment().withProperty("auriga.events.nats-url", NatsExtension.url());
    var platform = new PlatformCombinedConfiguration();
    var meters = new SimpleMeterRegistry();
    try (var connection = platform.aurigaNatsConnection(env)) {
      var clock = Clock.systemUTC();
      new ApplicationContextRunner()
          .withUserConfiguration(PlatformResourceConfiguration.class)
          .withPropertyValues(
              "auriga.platform.combined=true",
              "auriga.services.resource.enabled=true",
              "auriga.events.nats-url=" + NatsExtension.url(),
              "auriga.platform.resource.jdbc-url=" + url,
              "auriga.platform.resource.username=" + roles.runtime().role(),
              "auriga.platform.resource.password=",
              "auriga.platform.resource.migration-username=" + roles.owner().role(),
              "auriga.platform.resource.migration-password=")
          .withBean(OrgService.class, () -> mock(OrgService.class))
          .withBean(Clock.class, () -> clock)
          .withBean(EventMetrics.class, () -> new EventMetrics(meters, "platform"))
          .withBean(EventTransport.class, () -> platform.aurigaEventTransport(connection))
          .run(
              ctx -> {
                assertNull(ctx.getStartupFailure());
                var forwarder = ctx.getBean("resourceOutboxForwarder", OutboxForwarder.class);
                assertTrue(forwarder.isRunning());
                var jdbc = new JdbcTemplate(ctx.getBean("resourceDataSource", DataSource.class));
                var tx =
                    new TransactionTemplate(
                        ctx.getBean("resourceTransactionManager", TenantTransactionManager.class));
                var events =
                    new CatalogEvents(
                        new OutboxEventPublisher(
                            jdbc,
                            "resource",
                            "resource",
                            null,
                            JsonMapper.builder().build(),
                            clock,
                            () -> {}));
                verifyPublication(connection, forwarder, jdbc, tx, events);
              });
    } finally {
      meters.close();
    }
  }

  private void verifyPublication(
      Connection connection,
      OutboxForwarder forwarder,
      JdbcTemplate jdbc,
      TransactionTemplate tx,
      CatalogEvents events)
      throws Exception {
    UUID tenant = UUID.randomUUID(), pkg = UUID.randomUUID(), version = UUID.randomUUID();
    var json = JsonMapper.builder().build();
    var data =
        json.createObjectNode()
            .put("packageId", pkg.toString())
            .put("versionId", version.toString())
            .put("version", "1.0.0")
            .put("kind", "skill")
            .put("signatureVersion", 2)
            .put("manifestDigest", "sha256:" + "a".repeat(64))
            .put("revision", 1);
    data.putArray("artifactDigests").add("sha256:" + "b".repeat(64));
    var sub = connection.subscribe(EventEnvelope.natsSubject(EVENT, "resource"));
    try {
      connection.flush(Duration.ofSeconds(5));
      forwarder.stop();
      UUID discarded =
          TenantContext.call(
              tenant,
              () ->
                  tx.execute(
                      status -> {
                        var id = events.publish(EVENT, pkg.toString(), data);
                        status.setRollbackOnly();
                        return id;
                      }));
      assertEquals(
          0,
          jdbc.queryForObject(
              "SELECT count(*) FROM resource.outbox_event WHERE id=?", Integer.class, discarded));
      UUID id =
          TenantContext.call(
              tenant, () -> tx.execute(status -> events.publish(EVENT, pkg.toString(), data)));
      String delivered =
          "SELECT published_at IS NOT NULL FROM resource.outbox_event WHERE id=? AND tenant_id=?";
      assertEquals(false, jdbc.queryForObject(delivered, Boolean.class, id, tenant));
      forwarder.start();
      var message = sub.nextMessage(Duration.ofSeconds(15));
      assertNotNull(message);
      var body = json.readTree(message.getData());
      assertEquals(id.toString(), body.path("id").asString());
      assertEquals(tenant.toString(), body.path("tenantid").asString());
      assertEquals(EVENT, body.path("type").asString());
      assertEquals(pkg.toString(), body.path("subject").asString());
      assertEquals(data, body.path("data"));
      await()
          .atMost(Duration.ofSeconds(15))
          .until(
              () -> Boolean.TRUE.equals(jdbc.queryForObject(delivered, Boolean.class, id, tenant)));
    } finally {
      sub.unsubscribe();
    }
  }
}
