package auriga.iam;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import auriga.common.error.AurigaException;
import auriga.iam.api.*;
import com.nimbusds.jose.jwk.*;
import com.nimbusds.jose.jwk.gen.ECKeyGenerator;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.*;

class AccessTokenPermissionsTest {
  private final UUID tenant = UUID.randomUUID(), owner = UUID.randomUUID();
  private final Clock clock = Clock.fixed(Instant.parse("2026-10-22T00:00:00Z"), ZoneOffset.UTC);
  private final ContractSchemas schemas = new ContractSchemas();
  private final PermissionResolver permissions = mock(PermissionResolver.class);
  private TokenService tokens;

  @BeforeEach
  void setup() throws Exception {
    var key = new ECKeyGenerator(Curve.P_256).keyID(UUID.randomUUID().toString()).generate();
    var keys = mock(SigningKeys.class);
    when(keys.current()).thenReturn(key);
    when(keys.jwks())
        .thenReturn(Json.object("keys", List.of(Json.read(key.toPublicJWK().toJSONString()))));
    tokens =
        new TokenService(keys, schemas, permissions, clock, "https://iam.example.com/", Map.of());
  }

  private void error(String code, Runnable work) {
    assertEquals(code, assertThrows(AurigaException.class, work::run).errorCode().code());
  }

  @Test
  void ordinaryAccessCannotIssueInstanceOrMismatchedContexts() {
    for (String context : List.of("instance", "unknown", "device", "service")) {
      error(
          "common.validation_failed",
          () ->
              tokens.access(
                  tenant,
                  owner.toString(),
                  "auriga.ai-gateway",
                  "user",
                  context,
                  UUID.randomUUID(),
                  null,
                  null,
                  null,
                  ""));
    }
    error(
        "common.validation_failed",
        () ->
            tokens.access(
                tenant,
                owner.toString(),
                "auriga.ai-gateway",
                "user",
                "portal",
                UUID.randomUUID(),
                null,
                null,
                null,
                ""));
    assertFalse(TokenService.allowedPermission("ai.providers.write", "instance"));
    assertFalse(TokenService.allowedPermission("ai.models.invoke", "instance"));
    assertFalse(TokenService.allowedPermission("ai.models.invoke", "unknown"));
  }

  @Test
  void portalFiltersEntireCatalogAndDeviceStaysWithinConnectPermissions() {
    Set<String> effective =
        new HashSet<>(Set.of("iam.providers.write", "org.roles.read", "ops.nodes.write"));
    M3PermissionCatalog.all().forEach(p -> effective.add(p.key()));
    effective.addAll(
        Set.of(
            "auriga.connect.collab.write",
            "auriga.connect.collab.admin",
            "auriga.connect.collab.grant"));
    when(permissions.resolve(any(), anyString(), anyString())).thenReturn(effective);
    var portal =
        tokens.verify(
            tokens.access(
                tenant,
                owner.toString(),
                "auriga",
                "user",
                "portal",
                UUID.randomUUID(),
                null,
                null,
                null,
                ""));
    Set<String> portalPerms =
        Set.copyOf(Json.MAPPER.convertValue(portal.path("perms"), List.class));
    assertFalse(portalPerms.contains("workspace.agents.write"));
    for (var permission : M3PermissionCatalog.all()) {
      assertEquals(
          !permission.adminOnly(), portalPerms.contains(permission.key()), permission.key());
    }
    assertFalse(
        portalPerms.stream()
            .anyMatch(p -> p.startsWith("iam.") || p.startsWith("org.") || p.startsWith("ops.")));
    var device =
        tokens.verify(
            tokens.access(
                tenant,
                owner.toString(),
                "auriga.ai-gateway",
                "device",
                "device",
                null,
                UUID.randomUUID(),
                null,
                null,
                ""));
    assertEquals(
        List.of("auriga.connect.collab.use", "auriga.connect.models.invoke"),
        Json.MAPPER.convertValue(device.path("perms"), List.class));
    assertEquals(
        Set.of("ai.models.invoke", "ai.usage.read"),
        M3PermissionCatalog.devicePermissions("auriga.connect.models.invoke"));
    var admin =
        tokens.verify(
            tokens.access(
                tenant,
                owner.toString(),
                "auriga",
                "user",
                "admin",
                UUID.randomUUID(),
                null,
                null,
                null,
                ""));
    assertTrue(effective.contains("workspace.agents.write"));
    assertEquals(effective, Set.copyOf(Json.MAPPER.convertValue(admin.path("perms"), List.class)));
  }
}
