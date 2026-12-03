package auriga.resource;

import static org.junit.jupiter.api.Assertions.*;

import auriga.common.context.TenantContext;
import auriga.common.persistence.*;
import auriga.resource.persistence.ResourceStore;
import auriga.testsupport.PostgresExtension;
import java.util.UUID;
import java.util.concurrent.*;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.jdbc.core.JdbcTemplate;

@ExtendWith(PostgresExtension.class)
class CatalogMarketMigrationTest {
  @Test
  void backfillsAndMaintainsMarketCountersUnderTenantRoles() throws Exception {
    var roles =
        PostgresExtension.serviceRoles(
            CatalogMarketMigrationTest.class, "market_owner", "market_runtime", "resource");
    CommonMigrations.migrate(roles.owner().dataSource(), "resource");
    var config =
        Flyway.configure()
            .dataSource(roles.owner().dataSource())
            .schemas("resource")
            .defaultSchema("resource")
            .locations("classpath:db/resource");
    CommonMigrations.serviceFlyway(config.target("20").load()).migrate();
    var jdbc = new JdbcTemplate(roles.runtime().dataSource());
    var tx = new ResourceStore(jdbc, new TenantTransactionManager(roles.runtime().dataSource()));
    var first = new Fixture(jdbc, tx);
    var second = new Fixture(jdbc, tx);
    var client = UuidV7.next();
    first.write(
        () -> {
          first.seed();
          first.desktop(client, "applied", null);
          first.desktop(client, "disabled", null);
          first.desktop(UuidV7.next(), "applied", false);
          first.cloud();
          first.star(UuidV7.next());
        });
    second.write(
        () -> {
          second.seed();
          second.desktop(client, "disabled", null);
        });

    CommonMigrations.serviceFlyway(config.target("21").load()).migrate();
    first.counts(2, 1);
    second.counts(1, 0);
    var ownerJdbc = new JdbcTemplate(roles.owner().dataSource());
    assertEquals(
        5,
        ownerJdbc.queryForObject(
            """
        SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='resource' AND c.relrowsecurity AND c.relforcerowsecurity
          AND c.relname IN ('catalog_package','catalog_installation','catalog_instance_installation',
            'catalog_plugin_star','catalog_market_desktop_client')
        """,
            Integer.class));
    second.write(
        () ->
            assertEquals(
                0,
                jdbc.update(
                    "DELETE FROM resource.catalog_installation WHERE tenant_id=? AND package_id=?",
                    first.tenant,
                    first.pkg)));

    var addedClient = UuidV7.next();
    var start = new CountDownLatch(1);
    Callable<Void> report =
        () -> {
          assertTrue(start.await(10, TimeUnit.SECONDS));
          first.write(() -> first.desktop(addedClient, "applied", true));
          return null;
        };
    try (var pool = Executors.newFixedThreadPool(2)) {
      var a = pool.submit(report);
      var b = pool.submit(report);
      start.countDown();
      a.get(10, TimeUnit.SECONDS);
      b.get(10, TimeUnit.SECONDS);
    }
    first.counts(3, 1);
    assertThrows(
        IllegalStateException.class,
        () ->
            first.write(
                () -> {
                  first.cloud();
                  throw new IllegalStateException("rollback");
                }));
    first.counts(3, 1);
    first.write(
        () -> {
          jdbc.update(
              "UPDATE resource.catalog_installation SET market_installed=false WHERE client_id=?",
              client);
          jdbc.update("DELETE FROM resource.catalog_installation WHERE client_id=?", addedClient);
          jdbc.update(
              "UPDATE resource.catalog_instance_installation SET market_installed=false WHERE market_installed");
        });
    first.counts(0, 1);
    second.counts(1, 0);
  }

  private static final class Fixture {
    final JdbcTemplate jdbc;
    final ResourceStore tx;
    final UUID tenant = UuidV7.next(), pkg = UuidV7.next(), version = UuidV7.next();

    Fixture(JdbcTemplate jdbc, ResourceStore tx) {
      this.jdbc = jdbc;
      this.tx = tx;
    }

    void write(Runnable action) {
      TenantContext.run(
          tenant,
          () ->
              tx.write(
                  () -> {
                    action.run();
                    return null;
                  }));
    }

    void seed() {
      var owner = UuidV7.next();
      jdbc.update(
          """
          INSERT INTO resource.catalog_package(id,tenant_id,owner_id,name,kind,visibility,created_at)
          VALUES(?,?,?,'fixture','plugin','tenant',now())
          """,
          pkg,
          tenant,
          owner);
      jdbc.update(
          """
          INSERT INTO resource.catalog_version(id,tenant_id,package_id,author_id,version,digest,
            manifest_bytes,manifest,state,minimum_risk,risk,created_at)
          VALUES(?,?,?,?,'1.0.0',?,?,'{}','draft','r1','r1',now())
          """,
          version,
          tenant,
          pkg,
          owner,
          "sha256:" + "0".repeat(64),
          new byte[] {123, 125});
    }

    void desktop(UUID client, String state, Boolean active) {
      jdbc.update(
          """
          INSERT INTO resource.catalog_installation(id,tenant_id,owner_id,client_id,package_id,
            version_id,revision,document,market_installed)
          VALUES(?,?,?,?,?,?,1,jsonb_build_object('report',jsonb_build_object('state',?::text)),?)
          """,
          UuidV7.next(),
          tenant,
          UuidV7.next(),
          client,
          pkg,
          version,
          state,
          active);
    }

    void cloud() {
      jdbc.update(
          """
          INSERT INTO resource.catalog_instance_installation(id,tenant_id,instance_id,owner_id,
            package_id,revision,resource,selection_revision,market_installed)
          VALUES(?,?,?,?,?,1,'{}',1,true)
          """,
          UuidV7.next(),
          tenant,
          UuidV7.next(),
          UuidV7.next(),
          pkg);
    }

    void star(UUID account) {
      jdbc.update(
          """
          INSERT INTO resource.catalog_plugin_star(tenant_id,package_id,account_id) VALUES(?,?,?)
          """,
          tenant,
          pkg,
          account);
    }

    void counts(int installs, int stars) {
      var row =
          TenantContext.call(
              tenant,
              () ->
                  tx.read(
                      () ->
                          jdbc.queryForMap(
                              "SELECT installation_count,star_count FROM resource.catalog_package WHERE id=?",
                              pkg)));
      assertEquals(installs, row.get("installation_count"));
      assertEquals(stars, row.get("star_count"));
    }
  }
}
