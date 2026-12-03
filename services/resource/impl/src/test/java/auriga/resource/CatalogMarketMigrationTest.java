package auriga.resource;

import static org.junit.jupiter.api.Assertions.*;

import auriga.common.context.TenantContext;
import auriga.common.persistence.*;
import auriga.resource.persistence.ResourceStore;
import auriga.testsupport.PostgresExtension;
import java.util.UUID;
import java.util.concurrent.*;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.jdbc.core.JdbcTemplate;

@ExtendWith(PostgresExtension.class)
class CatalogMarketMigrationTest {
  private static final UUID legacyClient = UuidV7.next();
  private static Fixture first;
  private static Fixture second;
  private static JdbcTemplate ownerJdbc;

  @BeforeAll
  static void migrateWithLegacyData() {
    var roles =
        PostgresExtension.serviceRoles(
            CatalogMarketMigrationTest.class, "market_owner", "market_runtime", "resource");
    ownerJdbc = new JdbcTemplate(roles.owner().dataSource());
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
    first = new Fixture(jdbc, tx);
    second = new Fixture(jdbc, tx);
    var nextVersion = UuidV7.next();
    first.write(
        () -> {
          first.seed();
          first.seedVersion(nextVersion, "2.0.0");
          first.desktop(legacyClient, "applied", null);
          first.desktop(legacyClient, "disabled", null, nextVersion);
          first.desktop(UuidV7.next(), "applied", false);
          first.cloud();
          first.star(UuidV7.next());
        });
    second.write(
        () -> {
          second.seed();
          second.desktop(legacyClient, "disabled", null);
        });

    CommonMigrations.serviceFlyway(config.target("21").load()).migrate();
  }

  @Test
  void backfillsAndMaintainsMarketCountersUnderTenantRoles() throws Exception {
    var jdbc = first.jdbc;
    first.counts(2, 1);
    second.counts(1, 0);
    assertRls(first, second);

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
                  first.desktop(UuidV7.next(), "applied", true);
                  throw new IllegalStateException("rollback");
                }));
    first.counts(3, 1);
    first.write(
        () -> {
          jdbc.update(
              "UPDATE resource.catalog_installation SET market_installed=false WHERE client_id=?",
              legacyClient);
          jdbc.update("DELETE FROM resource.catalog_installation WHERE client_id=?", addedClient);
          jdbc.update(
              "UPDATE resource.catalog_instance_installation SET market_installed=false WHERE market_installed");
        });
    first.counts(0, 1);
    second.counts(1, 0);
  }

  private void assertRls(Fixture first, Fixture second) {
    var jdbc = first.jdbc;
    assertEquals(
        7,
        ownerJdbc.queryForObject(
            """
        SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='resource' AND c.relrowsecurity AND c.relforcerowsecurity
          AND c.relname IN ('catalog_package','catalog_installation','catalog_instance_installation',
            'catalog_plugin_star','catalog_market_desktop_client','catalog_market_total','catalog_market_delta')
        """,
            Integer.class));
    second.write(
        () -> {
          assertEquals(
              0,
              jdbc.update(
                  "DELETE FROM resource.catalog_installation WHERE tenant_id=? AND package_id=?",
                  first.tenant,
                  first.pkg));
          assertEquals(
              0,
              jdbc.queryForObject(
                  "SELECT count(*) FROM resource.catalog_market_count WHERE tenant_id=? AND package_id=?",
                  Integer.class,
                  first.tenant,
                  first.pkg));
        });
  }

  @Test
  void concurrentLastReportReplacementAndStarChangesKeepExactCounts() throws Exception {
    var fixture = new Fixture(first.jdbc, first.tx);
    var client = UuidV7.next();
    var oldAccount = UuidV7.next();
    var newAccount = UuidV7.next();
    fixture.write(
        () -> {
          fixture.seed();
          fixture.desktop(client, "applied", true);
          fixture.star(oldAccount);
        });

    interleave(
        () ->
            fixture.write(
                () -> {
                  assertEquals(
                      1,
                      fixture.jdbc.update(
                          "DELETE FROM resource.catalog_installation WHERE tenant_id=? AND package_id=? AND client_id=?",
                          fixture.tenant,
                          fixture.pkg,
                          client));
                  barrier();
                  barrier();
                }),
        () ->
            fixture.write(
                () -> {
                  barrier();
                  fixture.desktop(client, "disabled", true);
                  barrier();
                }));
    fixture.counts(1, 1);
    fixture.write(() -> assertEquals(1, fixture.pendingReports(client)));

    interleave(
        () ->
            fixture.write(
                () -> {
                  assertEquals(
                      1,
                      fixture.jdbc.update(
                          "DELETE FROM resource.catalog_plugin_star WHERE tenant_id=? AND package_id=? AND account_id=?",
                          fixture.tenant,
                          fixture.pkg,
                          oldAccount));
                  barrier();
                }),
        () ->
            fixture.write(
                () -> {
                  fixture.star(newAccount);
                  barrier();
                }));
    fixture.counts(1, 1);
  }

  @Test
  void sameClientAcrossOwnersCommitsOppositePackageUpdates() throws Exception {
    var a = new Fixture(first.jdbc, first.tx);
    var b = new Fixture(first.jdbc, first.tx, a.tenant);
    var client = UuidV7.next();
    var owner1 = UuidV7.next();
    var owner2 = UuidV7.next();
    a.write(
        () -> {
          for (var pkg : new Fixture[] {a, b}) {
            var version2 = UuidV7.next();
            pkg.seed();
            pkg.seedVersion(version2, "2.0.0");
            pkg.desktop(client, owner1, "removed", false, pkg.version);
            pkg.desktop(client, owner2, "removed", false, version2);
          }
        });

    interleave(
        () ->
            a.write(
                () -> {
                  a.reportDesktop(client, owner1, true);
                  barrier();
                  b.reportDesktop(client, owner1, true);
                  barrier();
                }),
        () ->
            b.write(
                () -> {
                  b.reportDesktop(client, owner2, true);
                  barrier();
                  a.reportDesktop(client, owner2, true);
                  barrier();
                }));

    for (var pkg : new Fixture[] {a, b}) {
      pkg.counts(1, 0);
      pkg.write(
          () -> {
            var counts =
                pkg.jdbc.queryForMap(
                    """
            SELECT count(DISTINCT version_id) AS versions, count(DISTINCT client_id) AS clients
            FROM resource.catalog_installation
            WHERE tenant_id=? AND package_id=? AND market_installed
            """,
                    pkg.tenant,
                    pkg.pkg);
            assertEquals(2L, counts.get("versions"));
            assertEquals(1L, counts.get("clients"));
          });
    }

    a.write(
        () -> {
          assertEquals(1, a.pendingReports(client));
          assertEquals(1, b.pendingReports(client));
          a.reportDesktop(client, owner1, false);
          b.reportDesktop(client, owner1, false);
          assertEquals(0, a.pendingReports(client));
          assertEquals(0, b.pendingReports(client));
        });
    a.counts(1, 0);
    b.counts(1, 0);

    interleave(
        () ->
            a.write(
                () -> {
                  a.star(owner1);
                  barrier();
                  barrier();
                }),
        () ->
            a.write(
                () -> {
                  barrier();
                  a.reportDesktop(client, owner2, false);
                  barrier();
                }));
    a.counts(0, 1);
    a.write(() -> assertEquals(1, a.pendingReports(client)));
    second.write(() -> assertEquals(0, a.pendingReports(client)));

    a.write(
        () -> {
          a.star(owner2);
          b.reportDesktop(client, owner2, false);
          assertEquals(0, a.pendingReports(client));
          assertEquals(0, b.pendingReports(client));
        });
    a.counts(0, 2);
    b.counts(0, 0);
  }

  @ParameterizedTest
  @CsvSource({"false,true,1", "false,false,2", "true,false,2"})
  void oppositePackageUpdatesCommitUnderRuntimeRole(
      boolean desktop, boolean reversePreviouslyActive, int expected) throws Exception {
    var a = new Fixture(first.jdbc, first.tx);
    var b = new Fixture(first.jdbc, first.tx, a.tenant);
    var instance1 = UuidV7.next();
    var instance2 = UuidV7.next();
    a.write(
        () -> {
          a.seed();
          b.seed();
          a.seedObservation(instance1, false, desktop);
          b.seedObservation(instance1, reversePreviouslyActive, desktop);
          b.seedObservation(instance2, false, desktop);
          a.seedObservation(instance2, reversePreviouslyActive, desktop);
        });

    interleave(
        () ->
            a.write(
                () -> {
                  a.reportObservation(instance1, true, desktop);
                  barrier();
                  b.reportObservation(instance1, !reversePreviouslyActive, desktop);
                  barrier();
                }),
        () ->
            b.write(
                () -> {
                  b.reportObservation(instance2, true, desktop);
                  barrier();
                  a.reportObservation(instance2, !reversePreviouslyActive, desktop);
                  barrier();
                }));
    a.counts(expected, 0);
    b.counts(expected, 0);
    a.write(
        () -> {
          assertEquals(
              2,
              a.jdbc.queryForObject(
                  "SELECT count(*) FROM resource.catalog_market_delta WHERE tenant_id=?",
                  Integer.class,
                  a.tenant));
          a.reportObservation(instance1, false, desktop);
          b.reportObservation(instance2, false, desktop);
        });
    a.counts(expected - 1, 0);
    b.counts(expected - 1, 0);
    a.write(
        () ->
            assertEquals(
                0,
                a.jdbc.queryForObject(
                    "SELECT count(*) FROM resource.catalog_market_delta WHERE tenant_id=?",
                    Integer.class,
                    a.tenant)));
  }

  private final CyclicBarrier firstWrite = new CyclicBarrier(2);

  private void barrier() {
    try {
      firstWrite.await(10, TimeUnit.SECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new AssertionError(e);
    } catch (BrokenBarrierException | TimeoutException e) {
      throw new AssertionError(e);
    }
  }

  private static void interleave(Runnable first, Runnable second) throws Exception {
    try (var pool = Executors.newFixedThreadPool(2)) {
      var a = pool.submit(first);
      var b = pool.submit(second);
      a.get(15, TimeUnit.SECONDS);
      b.get(15, TimeUnit.SECONDS);
    }
  }

  private static final class Fixture {
    final JdbcTemplate jdbc;
    final ResourceStore tx;
    final UUID tenant, pkg = UuidV7.next(), version = UuidV7.next(), owner = UuidV7.next();

    Fixture(JdbcTemplate jdbc, ResourceStore tx) {
      this(jdbc, tx, UuidV7.next());
    }

    Fixture(JdbcTemplate jdbc, ResourceStore tx, UUID tenant) {
      this.tenant = tenant;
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
      jdbc.update(
          """
          INSERT INTO resource.catalog_package(id,tenant_id,owner_id,name,kind,visibility,created_at)
          VALUES(?,?,?,?,'plugin','tenant',now())
          """,
          pkg,
          tenant,
          owner,
          "fixture-" + pkg);
      seedVersion(version, "1.0.0");
    }

    void seedVersion(UUID version, String label) {
      jdbc.update(
          """
          INSERT INTO resource.catalog_version(id,tenant_id,package_id,author_id,version,digest,
            manifest_bytes,manifest,state,minimum_risk,risk,created_at)
          VALUES(?,?,?,?,?,?,?,'{}','draft','r1','r1',now())
          """,
          version,
          tenant,
          pkg,
          owner,
          label,
          "sha256:" + "0".repeat(64),
          new byte[] {123, 125});
    }

    void desktop(UUID client, String state, Boolean active) {
      desktop(client, state, active, version);
    }

    void desktop(UUID client, String state, Boolean active, UUID version) {
      desktop(client, UuidV7.next(), state, active, version);
    }

    void desktop(UUID client, UUID reportOwner, String state, Boolean active, UUID version) {
      jdbc.update(
          """
          INSERT INTO resource.catalog_installation(id,tenant_id,owner_id,client_id,package_id,
            version_id,revision,document,market_installed)
          VALUES(?,?,?,?,?,?,1,jsonb_build_object('report',jsonb_build_object('state',?::text)),?)
          """,
          UuidV7.next(),
          tenant,
          reportOwner,
          client,
          pkg,
          version,
          state,
          active);
    }

    void cloud() {
      cloud(UuidV7.next(), true);
    }

    void cloud(UUID instance, boolean active) {
      jdbc.update(
          """
          INSERT INTO resource.catalog_instance_installation(id,tenant_id,instance_id,owner_id,
            package_id,revision,resource,selection_revision,market_installed)
          VALUES(?,?,?,?,?,1,'{}',1,?)
          """,
          UuidV7.next(),
          tenant,
          instance,
          owner,
          pkg,
          active);
    }

    void seedObservation(UUID source, boolean active, boolean desktop) {
      if (desktop) desktop(source, active ? "applied" : "removed", active);
      else cloud(source, active);
    }

    void reportObservation(UUID source, boolean active, boolean desktop) {
      String table = desktop ? "catalog_installation" : "catalog_instance_installation";
      String clientColumn = desktop ? "client_id" : "instance_id";
      assertEquals(
          1,
          jdbc.update(
              "UPDATE resource."
                  + table
                  + " SET market_installed=?"
                  + " WHERE tenant_id=? AND package_id=? AND "
                  + clientColumn
                  + "=?",
              active,
              tenant,
              pkg,
              source));
    }

    void reportDesktop(UUID client, UUID reportOwner, boolean active) {
      assertEquals(
          1,
          jdbc.update(
              """
          UPDATE resource.catalog_installation SET market_installed=?
          WHERE tenant_id=? AND package_id=? AND client_id=? AND owner_id=?
          """,
              active,
              tenant,
              pkg,
              client,
              reportOwner));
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

    int pendingReports(UUID client) {
      return jdbc.queryForObject(
          """
          SELECT count(*) FROM resource.catalog_market_delta
          WHERE tenant_id=? AND package_id=? AND client_id=?
          """,
          Integer.class,
          tenant,
          pkg,
          client);
    }

    void counts(long installs, long stars) {
      var row =
          TenantContext.call(
              tenant,
              () ->
                  tx.read(
                      () ->
                          jdbc.queryForMap(
                              "SELECT installation_count,star_count FROM resource.catalog_market_count WHERE package_id=?",
                              pkg)));
      assertEquals(installs, row.get("installation_count"));
      assertEquals(stars, row.get("star_count"));
    }
  }
}
