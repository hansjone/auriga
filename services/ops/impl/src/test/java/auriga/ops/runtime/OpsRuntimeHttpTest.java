package auriga.ops.runtime;

import static org.junit.jupiter.api.Assertions.*;

import auriga.ops.backup.OpsBackupController;
import java.net.URI;
import java.net.http.*;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.*;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.*;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.*;
import tools.jackson.databind.node.ObjectNode;

/** Actual HTTP routing, validation, authorization advisor and single-use streaming download. */
@SpringBootTest(
    classes = OpsRuntimeHttpTest.App.class,
    webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties = {
      "auriga.ops.runtime.enabled=true",
      "auriga.services.ops.enabled=true",
      "auriga.grpc.server.enabled=false",
      "auriga.logging.json=false",
      "server.address=127.0.0.1",
      "spring.autoconfigure.exclude=org.springframework.boot.jdbc.autoconfigure.DataSourceAutoConfiguration,org.springframework.boot.flyway.autoconfigure.FlywayAutoConfiguration,auriga.common.autoconfigure.AurigaPersistenceAutoConfiguration,auriga.common.autoconfigure.AurigaEventsAutoConfiguration"
    })
@DirtiesContext
class OpsRuntimeHttpTest {
  static final UUID TENANT = UUID.fromString("00000000-0000-0000-0000-000000000001");
  @TempDir static Path directory;

  @Value("${local.server.port}")
  int port;

  @Autowired OpsRuntimeStore store;

  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry registry) {
    registry.add("auriga.ops.runtime.directory", () -> directory.toString());
    registry.add("auriga.ops.runtime.tenant-id", TENANT::toString);
  }

  @EnableAutoConfiguration
  @Import({OpsRuntimeConfiguration.class, OpsInventoryController.class, OpsBackupController.class})
  static class App {
    @Bean
    OpsRuntimeService.InventoryAccess inventoryAccess() {
      return (tenant, account) ->
          TENANT.equals(tenant)
              && account.equals(UUID.fromString("00000000-0000-0000-0000-000000000002"));
    }

    // Signature verification belongs to the shared decoder tests; keep real filters/advisors here.
    @Bean
    JwtDecoder decoder() {
      return token ->
          Jwt.withTokenValue(token)
              .header("alg", "test")
              .subject(
                  token.equals("delegated") || token.equals("backup-reader")
                      ? "00000000-0000-0000-0000-000000000003"
                      : "00000000-0000-0000-0000-000000000002")
              .claim(
                  "tid",
                  token.equals("other-tenant") ? UUID.randomUUID().toString() : TENANT.toString())
              .claim("ptyp", "user")
              .claim("ctx", token.equals("portal") ? "portal" : "admin")
              .claim("sid", "test-session")
              .claim("mtyp", "member")
              .claim(
                  "perms",
                  token.equals("no-permission")
                      ? List.of()
                      : token.equals("backup-reader")
                          ? List.of("ops.backups.read")
                          : List.of(
                              "ops.backups.read",
                              "ops.backups.write",
                              "ops.backups.download",
                              "ops.inventory.read"))
              .claim(
                  "stepup_time",
                  Instant.now().minusSeconds(token.equals("stale") ? 601 : 0).getEpochSecond())
              .issuedAt(Instant.now())
              .expiresAt(Instant.now().plusSeconds(300))
              .build();
    }
  }

  HttpResponse<String> request(String method, String path, String token, String body, String ticket)
      throws Exception {
    var builder =
        HttpRequest.newBuilder(
            URI.create("http://127.0.0.1:" + port + "/api/workspace/v1/admin/ops" + path));
    if (token != null) builder.header("Authorization", "Bearer " + token);
    if (ticket != null) builder.header("X-Download-Unused", ticket);
    builder.header(
        "Content-Type",
        path.endsWith("/download") ? "application/x-www-form-urlencoded" : "application/json");
    builder.method(
        method,
        body == null
            ? (ticket == null
                ? HttpRequest.BodyPublishers.noBody()
                : HttpRequest.BodyPublishers.ofString("csrf=test&ticket=" + ticket))
            : HttpRequest.BodyPublishers.ofString(body));
    try (var client = HttpClient.newHttpClient()) {
      return client.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    }
  }

  @Test
  void onlyActiveTenantOwnersCanReadInventory() throws Exception {
    assertEquals(401, request("GET", "/inventory", null, null, null).statusCode());
    for (String denied :
        List.of("portal", "other-tenant", "no-permission", "delegated", "backup-reader"))
      assertEquals(403, request("GET", "/inventory", denied, null, null).statusCode());
    var response = request("GET", "/inventory", "admin", null, null);
    assertEquals(200, response.statusCode());
    assertEquals(
        OpsRuntimeStore.JSON.createObjectNode().putNull("inventory"),
        OpsRuntimeStore.JSON.readTree(response.body()));
    store.change(
        state -> {
          ObjectNode snapshot =
              OpsRuntimeStore.JSON.createObjectNode().put("reportedAt", "2026-12-20T01:00:00Z");
          snapshot.putArray("items").addObject().put("imageId", "sha256:restricted");
          state.set("inventory", snapshot);
          return null;
        });
    assertTrue(
        request("GET", "/inventory", "admin", null, null).body().contains("sha256:restricted"));
    for (String subject : List.of("backup-reader", "admin")) {
      var res = request("GET", "/backups", subject, null, null);
      assertEquals(200, res.statusCode());
      assertEquals(
          OpsRuntimeStore.JSON.createObjectNode().put("reportedAt", "2026-12-20T01:00:00Z"),
          OpsRuntimeStore.JSON.readTree(res.body()).path("worker"));
      assertFalse(res.body().contains("sha256:restricted"));
    }
    assertEquals(405, request("POST", "/inventory", "admin", "{}", null).statusCode());
    assertEquals(
        404, request("POST", "/upgrades", "admin", "{}", "request-key-00001").statusCode());
  }

  @Test
  void enforcesAdminTenantPermissionAndStepUpOverHttp() throws Exception {
    assertEquals(401, request("GET", "/backups", null, null, null).statusCode());
    for (String denied : List.of("portal", "other-tenant", "no-permission"))
      assertEquals(403, request("GET", "/backups", denied, null, null).statusCode());
    assertEquals(200, request("GET", "/backups", "admin", null, null).statusCode());
    var stale =
        request(
            "PUT",
            "/backups/plan",
            "stale",
            "{\"enabled\":true,\"intervalHours\":24,\"revision\":0}",
            null);
    assertEquals(200, stale.statusCode());
    assertEquals(
        400,
        request(
                "PUT",
                "/backups/plan",
                "admin",
                "{\"enabled\":true,\"intervalHours\":0,\"revision\":0}",
                null)
            .statusCode());
    assertEquals(400, request("PUT", "/backups/plan", "admin", "{}", null).statusCode());
  }

  @Test
  void downloadRequiresFreshTicketAndCannotReplay() throws Exception {
    UUID id = UUID.randomUUID();
    Files.createDirectories(directory.resolve("backups"));
    Files.writeString(directory.resolve("backups").resolve(id + ".dump"), "PGDMP-example");
    store.change(
        state -> {
          state
              .withArray("backups")
              .addObject()
              .put("id", id.toString())
              .put("status", "succeeded");
          return null;
        });
    var issued = request("POST", "/backups/" + id + "/tickets", "admin", null, null);
    assertEquals(200, issued.statusCode());
    assertEquals("no-store", issued.headers().firstValue("Cache-Control").orElseThrow());
    String ticket = OpsRuntimeStore.JSON.readTree(issued.body()).path("token").asString();
    var downloaded = request("POST", "/backups/" + id + "/download", "stale", null, ticket);
    assertEquals(200, downloaded.statusCode());
    assertEquals("PGDMP-example", downloaded.body());
    assertEquals("no-store", downloaded.headers().firstValue("Cache-Control").orElseThrow());
    assertEquals(
        403, request("POST", "/backups/" + id + "/download", "admin", null, ticket).statusCode());
    var audit = store.read().path("audit");
    assertEquals("completed", audit.get(audit.size() - 1).path("result").asString());
    assertEquals(
        403, request("DELETE", "/backups/" + id, "no-permission", null, null).statusCode());
    assertEquals(202, request("DELETE", "/backups/" + id, "stale", null, null).statusCode());
    assertEquals(
        404, request("POST", "/backups/" + id + "/tickets", "admin", null, null).statusCode());
  }
}
