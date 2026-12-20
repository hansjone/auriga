package auriga.iam;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.persistence.*;
import auriga.testsupport.PostgresExtension;
import java.time.*;
import java.util.*;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.jdbc.core.JdbcTemplate;

@ExtendWith(PostgresExtension.class)
class CredentialInventoryPostgresTest {
  static IamStore store;
  UUID tenant = UUID.randomUUID(), other = UUID.randomUUID();
  Clock clock = Clock.fixed(Instant.parse("2026-01-01T00:00:00Z"), ZoneOffset.UTC);

  @BeforeAll
  static void migrate() {
    var roles =
        PostgresExtension.serviceRoles(
            CredentialInventoryPostgresTest.class, "creds_owner", "creds_app", "iam");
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
  void authorizationRequiresAdminAudienceAndCredentialReadPermission() throws Exception {
    var list =
        auriga.common.security.AuthorizationRules.of(
            CredentialAdminController.class.getMethod(
                "list", String.class, String.class, boolean.class),
            CredentialAdminController.class);
    assertEquals(
        "common.unauthenticated",
        assertThrows(AurigaException.class, () -> list.check(null, clock)).errorCode().code());
    var denied =
        new auriga.common.security.AurigaPrincipal(
            UUID.randomUUID().toString(),
            tenant,
            auriga.common.security.PrincipalType.USER,
            auriga.common.security.TokenContext.ADMIN,
            null,
            null,
            null,
            List.of(),
            Set.of(),
            clock.instant(),
            null,
            "test");
    assertEquals(
        "common.forbidden",
        assertThrows(AurigaException.class, () -> list.check(denied, clock)).errorCode().code());
    var admin =
        new auriga.common.security.AurigaPrincipal(
            denied.subject(),
            tenant,
            denied.type(),
            denied.context(),
            null,
            null,
            null,
            List.of(),
            auriga.iam.api.M3PermissionCatalog.forRole("owner"),
            clock.instant(),
            null,
            "test");
    assertTrue(admin.permissions().contains("iam.credentials.read"));
    assertFalse(admin.permissions().contains("iam.keys.write"));
    list.check(admin, clock);
    var portal =
        new auriga.common.security.AurigaPrincipal(
            admin.subject(),
            tenant,
            admin.type(),
            auriga.common.security.TokenContext.PORTAL,
            null,
            null,
            null,
            List.of(),
            admin.permissions(),
            clock.instant(),
            clock.instant(),
            "test");
    assertEquals(
        "common.forbidden",
        assertThrows(AurigaException.class, () -> list.check(portal, clock)).errorCode().code());
  }

  @Test
  void onlyAcceptsPlatformMetadataFilters() {
    var inventory =
        new CredentialInventory(
            store, clock, List::of, new auriga.iam.api.CredentialInstallationScope(tenant));
    TenantContext.run(
        tenant,
        () -> {
          for (var type : List.of("managed", "node")) {
            assertThrows(AurigaException.class, () -> inventory.list(type, null, false));
          }
          assertThrows(
              AurigaException.class, () -> inventory.list(null, "instance_deleted", false));
        });
  }

  @Test
  void signingProjectionContainsOnlyMetadata() {
    String kid = UUID.randomUUID().toString();
    store.isolated(
        SigningKeys.PLATFORM,
        () ->
            store.insert(
                "signing_key",
                kid,
                Json.object(
                    "kid",
                    kid,
                    "state",
                    "retiring",
                    "publishedAt",
                    "2025-12-01T00:00:00Z",
                    "retainUntil",
                    "2026-01-02T00:00:00Z",
                    "private",
                    "must-not-leak",
                    "public",
                    Json.object("x", "must-not-leak")),
                null));
    var result =
        store.tenant(
            tenant,
            () ->
                new CredentialInventory(
                        store,
                        clock,
                        List::of,
                        new auriga.iam.api.CredentialInstallationScope(tenant))
                    .list("signing", "retiring", true));
    assertTrue(result.path("items").size() >= 1);
    assertFalse(result.toString().contains("must-not-leak"));
  }

  @Test
  void metadataSourcesCannotSmuggleSecretValuesAndMissingSourcesAreExplicit() {
    var source = mock(auriga.iam.api.CredentialMetadataSource.class);
    when(source.name()).thenReturn("fixture");
    when(source.snapshot())
        .thenReturn(
            new auriga.iam.api.CredentialMetadataSource.Snapshot(
                List.of(
                    new auriga.iam.api.CredentialMetadataSource.Entry(
                        "service:edge",
                        "service",
                        "iam-service-issuance",
                        "v1",
                        clock.instant(),
                        clock.instant().plusSeconds(60),
                        "active")),
                List.of(
                    new auriga.iam.api.CredentialMetadataSource.Gap(
                        "identity-header", "not_reported"))));
    var inventory =
        new CredentialInventory(
            store,
            clock,
            () -> List.of(source),
            new auriga.iam.api.CredentialInstallationScope(tenant));
    var result = TenantContext.call(tenant, () -> inventory.list("service", null, true));
    assertEquals(1, result.path("items").size());
    assertTrue(result.path("serviceMetadataAvailable").asBoolean());
    assertEquals("v1", result.path("items").get(0).path("versionLabel").asString());
    assertEquals("identity-header", result.path("sourceGaps").get(0).path("source").asString());
    assertFalse(result.toString().contains("private"));
  }

  @Test
  void unfilteredInventoryRejectsUnknownSourceTypesAndPreservesValidEntries() {
    var source = mock(auriga.iam.api.CredentialMetadataSource.class);
    when(source.name()).thenReturn("fixture");
    var entries =
        java.util.stream.Stream.of("managed", "node", "unknown", null, "keyset")
            .map(
                type ->
                    new auriga.iam.api.CredentialMetadataSource.Entry(
                        "entry:" + type, type, "fixture", "v1", clock.instant(), null, "active"))
            .toList();
    when(source.snapshot())
        .thenReturn(new auriga.iam.api.CredentialMetadataSource.Snapshot(entries, List.of()));
    var inventory =
        new CredentialInventory(
            store,
            clock,
            () -> List.of(source),
            new auriga.iam.api.CredentialInstallationScope(UUID.randomUUID()));
    var result = TenantContext.call(tenant, () -> inventory.list(null, null, false));
    assertEquals(1, result.path("items").size());
    assertEquals("entry:keyset", result.path("items").get(0).path("id").asString());
    assertFalse(result.path("serviceMetadataAvailable").asBoolean());
  }

  @Test
  void nonPlatformTenantCannotReadInstallationSources() {
    String kid = UUID.randomUUID().toString();
    store.isolated(
        SigningKeys.PLATFORM,
        () ->
            store.insert(
                "signing_key",
                kid,
                Json.object(
                    "kid", kid, "state", "current", "publishedAt", clock.instant().toString()),
                null));
    var source = mock(auriga.iam.api.CredentialMetadataSource.class);
    when(source.name()).thenReturn("iam-service-issuance");
    var inventory =
        new CredentialInventory(
            store,
            clock,
            () -> List.of(source),
            new auriga.iam.api.CredentialInstallationScope(other));
    var result = TenantContext.call(tenant, () -> inventory.list("signing", null, false));
    assertTrue(result.path("items").isEmpty());
    verify(source, never()).snapshot();
  }
}
