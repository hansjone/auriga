package auriga.iam;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import auriga.common.audit.AuditLogger;
import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.persistence.*;
import auriga.testsupport.PostgresExtension;
import java.time.Clock;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.jdbc.core.JdbcTemplate;

@ExtendWith(PostgresExtension.class)
class AdminDevicesPostgresTest {
  static IamStore store;

  @BeforeAll
  static void migrate() {
    var roles =
        PostgresExtension.serviceRoles(
            AdminDevicesPostgresTest.class, "devices_owner", "devices_app", "iam");
    CommonMigrations.migrate(roles.owner().dataSource(), "iam");
    CommonMigrations.serviceFlyway(
            Flyway.configure()
                .dataSource(roles.owner().dataSource())
                .schemas("iam")
                .locations("classpath:db/iam")
                .load())
        .migrate();
    store =
        new IamStore(
            new JdbcTemplate(roles.runtime().dataSource()),
            new TenantTransactionManager(roles.runtime().dataSource()));
  }

  @Test
  void issuedAccessAndRefreshAreInvalidAfterRevocation() {
    NativeConnectPostgresTest.migrate();
    var nativeLogin = new NativeConnectPostgresTest();
    nativeLogin.setup();
    TenantContext.run(
        nativeLogin.tenant,
        () -> {
          var token = nativeLogin.connected();
          var authority =
              new DeviceAccessAuthority(
                  NativeConnectPostgresTest.store, nativeLogin.sessions, nativeLogin.tokens);
          String access = token.path("access_token").asString();
          var identity = authority.access(access);
          assertNotNull(identity);
          var devices =
              new IamAdminDevices(
                  NativeConnectPostgresTest.store, nativeLogin.clock, mock(AuditLogger.class));
          assertEquals("native_tx", devices.get(identity.device()).path("accessMode").asString());
          devices.revoke(identity.device());
          assertNull(authority.access(access));
          assertEquals("invalid_grant", nativeLogin.rotate(token).path("error").asString());
        });
  }

  @Test
  void tenantIsolationProjectionAndRevocation() {
    tenantIsolationProjectionAndRevocation(false);
  }

  @Test
  void revokeRetainedAddressAfterLogout() {
    tenantIsolationProjectionAndRevocation(true);
  }

  private void tenantIsolationProjectionAndRevocation(boolean loggedOut) {
    UUID tenant = UUID.randomUUID();
    UUID account = UUID.randomUUID();
    String id = UUID.randomUUID().toString();
    var devices = new IamAdminDevices(store, Clock.systemUTC(), mock(AuditLogger.class));
    TenantContext.run(
        tenant,
        () -> {
          store.tx(
              () -> {
                store.insert(
                    "account", account.toString(), Json.object("displayName", "Alice"), null);
                return null;
              });
          store.tx(
              () ->
                  store.insert(
                      "device",
                      id,
                      Json.object(
                          "accountId",
                          account.toString(),
                          "name",
                          "Desktop",
                          "kind",
                          "dsh_connect",
                          "scope",
                          "auriga.connect",
                          "refreshHash",
                          "secret",
                          "revoked",
                          false),
                      null));
          store.tx(
              () -> {
                store
                    .networkJdbc()
                    .update(
                        "INSERT INTO iam.network_realm(tenant_id,realm) VALUES (?,?)",
                        tenant,
                        loggedOut ? 27 : 26);
                store
                    .networkJdbc()
                    .update(
                        "INSERT INTO iam.network_node(tenant_id,node,account_id,device_id) VALUES (?,18446744073709551615,?,?)",
                        tenant,
                        account,
                        UUID.fromString(id));
                return null;
              });
          var networkRow = devices.list("Alice", null, true).path("items").get(0);
          assertEquals("field", networkRow.path("endpointType").asString());
          for (var mode :
              new String[] {"unknown", StandardDevices.MODE, "manual", "native_tx", "other"}) {
            if (!mode.equals("unknown")) {
              store.tx(
                  () -> {
                    var row = store.byId("device", id, true);
                    row.put("authorizationMode", mode);
                    store.save("device", row);
                    return null;
                  });
            }
            String expected =
                switch (mode) {
                  case "native_tx" -> "native_tx";
                  case "manual", StandardDevices.MODE -> "manual";
                  default -> "unknown";
                };
            assertEquals(
                expected,
                devices
                    .list("Alice", null, true)
                    .path("items")
                    .get(0)
                    .path("accessMode")
                    .asString());
            assertEquals(expected, devices.get(id, true).path("accessMode").asString());
            assertEquals(expected, devices.get(id).path("accessMode").asString());
          }
          assertEquals(devices.get(id).path("systemAddress"), networkRow.path("systemAddress"));
          assertFalse(networkRow.has("refreshHash"));
          assertEquals(1, devices.list(null, "unknown").path("items").size());
          assertEquals(1, devices.list("alice", null).path("items").size());
          assertEquals(0, devices.list(null, "online").path("items").size());
          assertEquals("18446744073709551615", devices.get(id).path("networkNode").asString());
          assertEquals(
              (loggedOut ? "aur1:1b" : "aur1:1a") + ".ffffffffffffffff.0",
              devices.get(id).path("systemAddress").asString());
          assertEquals(
              (loggedOut ? "aur1:1b" : "aur1:1a") + ".ffffffffffffffff.0",
              devices.list("alice", null).path("items").get(0).path("systemAddress").asString());
          store.tx(
              () ->
                  store.insert(
                      "network_ingress",
                      "a".repeat(26),
                      Json.object(
                          "device",
                          id,
                          "serverId",
                          "N" + "A".repeat(55),
                          "clientId",
                          "1",
                          "account",
                          "CLIENTS",
                          "userNkey",
                          "not-for-the-browser"),
                      null));
          assertEquals(1, devices.connectionBindings().path("items").size());
          assertFalse(devices.connectionBindings().path("items").get(0).has("userNkey"));
          assertFalse(devices.get(id).has("refreshHash"));
          assertEquals("active", devices.get(id).path("status").asString());
          if (loggedOut) {
            // Logging out revokes the credential but preserves the installation's address.
            store.tx(
                () -> {
                  var device = store.byId("device", id, true);
                  device.put("revoked", true);
                  store.save("device", device);
                  return store
                      .networkJdbc()
                      .update(
                          "UPDATE iam.network_node SET installation_key=? WHERE tenant_id=? AND device_id=?",
                          "a".repeat(43),
                          tenant,
                          UUID.fromString(id));
                });
            assertEquals("revoked", devices.get(id).path("status").asString());
            assertEquals(
                (loggedOut ? "aur1:1b" : "aur1:1a") + ".ffffffffffffffff.0",
                devices.get(id).path("systemAddress").asString());
          }
          assertEquals("revoked", devices.revoke(id).path("status").asString());
          assertEquals(1, devices.connectionBindings().path("items").size());
          assertFalse(devices.get(id).has("systemAddress"));
          assertTrue(store.tx(() -> store.get("device", id, false)).path("revoked").asBoolean());
          assertTrue(
              store.tx(
                  () ->
                      store
                          .networkJdbc()
                          .queryForObject(
                              "SELECT revoked FROM iam.network_node WHERE tenant_id=? AND device_id=?",
                              Boolean.class,
                              tenant,
                              UUID.fromString(id))));
          assertEquals("revoked", devices.revoke(id).path("status").asString());
          assertEquals(0, devices.list("other", null).path("items").size());
          String managed = UUID.randomUUID().toString();
          store.tx(
              () ->
                  store.insert(
                      "device",
                      managed,
                      Json.object(
                          "accountId",
                          account.toString(),
                          "kind",
                          "dsh_connect",
                          "deviceType",
                          "managed",
                          "scope",
                          "auriga.connect"),
                      null));
          assertEquals(1, devices.list(null, null).path("items").size());
          assertEquals(
              "common.not_found",
              assertThrows(AurigaException.class, () -> devices.revoke(managed))
                  .errorCode()
                  .code());
        });
    TenantContext.run(
        UUID.randomUUID(),
        () -> {
          assertEquals(0, devices.list(null, null).path("items").size());
          assertEquals(0, devices.connectionBindings().path("items").size());
          var e = assertThrows(AurigaException.class, () -> devices.revoke(id));
          assertEquals("common.not_found", e.errorCode().code());
        });
  }

  @Test
  void networkInventoryExcludesRetiredEndpoints() {
    var tenant = UUID.randomUUID();
    var account = UUID.randomUUID();
    var retired = UUID.randomUUID();
    var client = UUID.randomUUID();
    var devices = new IamAdminDevices(store, Clock.systemUTC(), mock(AuditLogger.class));
    TenantContext.run(
        tenant,
        () -> {
          store.tx(
              () -> {
                var jdbc = store.networkJdbc();
                store.insert(
                    "account", account.toString(), Json.object("displayName", "Cloud Alice"), null);
                jdbc.update("INSERT INTO iam.network_realm(tenant_id,realm) VALUES (?,31)", tenant);
                for (var id : java.util.List.of(retired, client)) {
                  boolean standard = id.equals(client);
                  var device =
                      Json.object(
                          "deviceId",
                          id.toString(),
                          "accountId",
                          account.toString(),
                          "scope",
                          standard ? "openid auriga.connect" : "auriga.connect",
                          "credentialHash",
                          "never-expose",
                          "revoked",
                          false);
                  if (standard) {
                    device.put("kind", "dsh_connect").put("authorizationMode", "standard_device");
                    device.set("desktopReport", Json.object("platform", "linux-x64"));
                  } else {
                    device.put("deviceType", "managed");
                  }
                  store.insert("device", id.toString(), device, null);
                  int node = standard ? 16 : 14;
                  jdbc.update(
                      "INSERT INTO iam.network_node(tenant_id,node,account_id,device_id) VALUES (?,?,?,?)",
                      tenant,
                      node,
                      account,
                      id);
                  store.insert(
                      "network_ingress",
                      "entry-" + node,
                      Json.object(
                          "device",
                          id.toString(),
                          "node",
                          String.valueOf(node),
                          "serverId",
                          "server",
                          "clientId",
                          String.valueOf(node),
                          "account",
                          "CLIENTS",
                          "userNkey",
                          "never-expose"),
                      null);
                }
                return null;
              });
          assertEquals(0, devices.list(null, null).path("items").size());
          var all = devices.list(null, null, true);
          assertEquals(1, all.path("items").size());
          assertFalse(all.path("items").get(0).has("platform"));
          assertFalse(all.path("items").get(0).has("desktopReport"));
          assertEquals(1, devices.list("alice", null, true).path("items").size());
          assertFalse(all.toString().contains("never-expose"));
          assertFalse(all.toString().contains(retired.toString()));
          assertEquals(
              "aur1:1f.10.0",
              devices.get(client.toString(), true).path("systemAddress").asString());
          assertEquals(
              "client", devices.get(client.toString(), true).path("endpointType").asString());
          var bindings = devices.connectionBindings();
          assertEquals(1, bindings.path("items").size());
          assertFalse(bindings.toString().contains(retired.toString()));
          assertFalse(bindings.toString().contains("never-expose"));
          for (var id : java.util.List.of(retired, client)) {
            assertThrows(AurigaException.class, () -> devices.get(id.toString()));
            assertThrows(AurigaException.class, () -> devices.revoke(id.toString()));
          }
          assertThrows(AurigaException.class, () -> devices.get(retired.toString(), true));
          store.tx(
              () ->
                  store
                      .networkJdbc()
                      .update(
                          "UPDATE iam.network_node SET revoked=true WHERE tenant_id=? AND device_id=?",
                          tenant,
                          client));
          assertFalse(devices.get(client.toString(), true).has("systemAddress"));
        });
    TenantContext.run(
        UUID.randomUUID(),
        () -> {
          assertEquals(0, devices.list(null, null, true).path("items").size());
          assertEquals(0, devices.connectionBindings().path("items").size());
          assertThrows(AurigaException.class, () -> devices.get(client.toString(), true));
        });
  }
}
