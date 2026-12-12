package auriga.iam;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import auriga.common.context.TenantContext;
import auriga.contracts.node.v1.*;
import auriga.iam.api.NetworkAuthority.Node;
import auriga.workspace.api.SharedDshAuthority;
import java.time.*;
import java.util.*;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;

class SystemNetworkTest {
  final UUID tenant = UUID.randomUUID(),
      subject = UUID.randomUUID(),
      endpoint = UUID.randomUUID(),
      runtime = UUID.randomUUID(),
      placement = UUID.randomUUID(),
      host = UUID.randomUUID(),
      instance = UUID.randomUUID();
  final Clock clock = Clock.fixed(Instant.parse("2026-12-01T00:00:00Z"), ZoneOffset.UTC);
  final Node node = new Node("2", "42", subject.toString(), endpoint.toString(), false, true);
  final SystemNetwork.Lease current =
      new SystemNetwork.Lease(
          node,
          runtime,
          placement,
          instance,
          2,
          5,
          clock.instant().plusSeconds(300),
          true,
          host,
          "");

  @Test
  @SuppressWarnings("unchecked")
  void onlyDedicatedBoundAuthorityMayJoinAndSubmit() {
    var store = mock(IamStore.class);
    when(store.tx(any())).thenAnswer(i -> ((Supplier<?>) i.getArgument(0)).get());
    var tokens = mock(TokenService.class);
    var workspace = mock(SharedDshAuthority.class);
    var provider = mock(ObjectProvider.class);
    when(provider.getIfAvailable()).thenReturn(workspace);
    var systems = spy(new SystemNetwork(store, tokens, provider, clock));
    doReturn(current).when(systems).find(null);
    var claims =
        Json.object(
            "aud",
            "auriga",
            "ptyp",
            "service_account",
            "ctx",
            "service",
            "scope",
            "auriga.system.network",
            "sub",
            subject.toString(),
            "tid",
            tenant.toString(),
            "systemHost",
            host.toString(),
            "systemEndpoint",
            endpoint.toString(),
            "placementEpoch",
            2,
            "placementRevision",
            5);
    when(tokens.verify("system")).thenReturn(claims);
    var binding =
        SharedDshBinding.newBuilder()
            .setTenantId(tenant.toString())
            .setMemberId(subject.toString())
            .setPlacementId(placement.toString())
            .setPhysicalInstanceId(instance.toString())
            .setEpoch(2)
            .setRevision(5)
            .setMode(DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED)
            .build();
    TenantContext.run(
        tenant,
        () -> {
          assertNull(systems.access("system", true));
          when(workspace.resolveNetwork(subject, placement, runtime, host))
              .thenReturn(new SharedDshAuthority.Placement(binding, "ready", 1));
          assertEquals(current, systems.access("system", true));
          assertEquals(runtime.toString(), current.snapshot().session());
          claims.put("systemHost", UUID.randomUUID().toString());
          assertNull(systems.access("system", true));
          claims.put("systemHost", host.toString());
          claims.put("systemBootstrap", UUID.randomUUID().toString());
          assertNull(systems.access("system", false));
          claims.remove("systemBootstrap");
          claims.put("did", endpoint.toString());
          assertNull(systems.access("system", false));
          claims.remove("did");
          claims.put("placementRevision", 4);
          assertNull(systems.access("system", true));
          claims.put("placementRevision", 5);
          when(workspace.resolveNetwork(subject, placement, runtime, host))
              .thenReturn(
                  new SharedDshAuthority.Placement(
                      binding.toBuilder().setEpoch(3).build(), "ready", 1));
          assertNull(systems.access("system", true));
          when(workspace.resolveNetwork(subject, placement, runtime, host))
              .thenReturn(new SharedDshAuthority.Placement(binding, "ready", 1));
          var reserved =
              new SystemNetwork.Lease(
                  node, runtime, placement, instance, 2, 5, current.until(), false, host, "");
          doReturn(reserved).when(systems).find(null);
          assertEquals(reserved, systems.access("system", false));
          assertNull(systems.access("system", true));
          doReturn(current, reserved).when(systems).find(null);
          assertNull(systems.access("system", true));
        });
  }

  @Test
  void systemAccessContractRequiresExclusiveIdentity() {
    var schemas = new ContractSchemas();
    var c =
        Json.object(
            "iss",
            "https://iam.test",
            "sub",
            subject.toString(),
            "tid",
            tenant.toString(),
            "aud",
            "auriga",
            "ptyp",
            "service_account",
            "ctx",
            "service",
            "exp",
            1800000000,
            "iat",
            1799999700,
            "jti",
            "test",
            "scope",
            "auriga.system.network",
            "systemEndpoint",
            endpoint.toString(),
            "systemHost",
            host.toString(),
            "placementEpoch",
            1,
            "placementRevision",
            2,
            "perms",
            List.of("collab.msgnet.read"));
    String path = "auth/access-token.schema.json";
    schemas.validate(path, c);
    c.put("systemBootstrap", UUID.randomUUID().toString());
    schemas.validate(path, c);
    for (String key :
        List.of(
            "systemEndpoint",
            "systemHost",
            "placementEpoch",
            "placementRevision",
            "scope",
            "perms")) {
      var bad = c.deepCopy();
      bad.remove(key);
      assertThrows(auriga.common.error.AurigaException.class, () -> schemas.validate(path, bad));
    }
    for (String key : List.of("did", "sid", "scope", "ctx", "ptyp")) {
      var bad = c.deepCopy();
      bad.put(key, subject.toString());
      assertThrows(auriga.common.error.AurigaException.class, () -> schemas.validate(path, bad));
    }
  }

  @Test
  void displayMetadataCannotOverrideIdentity() {
    assertEquals(
        "总部助手", Json.string(SystemNetwork.profile(Map.of("displayName", " 总部助手 ")), "displayName"));
    for (var key :
        List.of("role", "systemAddress", "ownerUserId", "tenantId", "workspace", "model"))
      assertThrows(
          auriga.common.error.AurigaException.class,
          () -> SystemNetwork.profile(Map.of(key, "headquarters")));
    assertThrows(
        auriga.common.error.AurigaException.class,
        () -> SystemNetwork.profile(Map.of("publicId", "x".repeat(81))));
  }

  @Test
  void leaseExpiryAndTicketGenerationAreIndependent() {
    assertTrue(
        current.matches(
            Json.object(
                "systemHost", host.toString(), "placementEpoch", 2, "placementRevision", 5)));
    assertFalse(
        current.matches(
            Json.object(
                "systemHost", host.toString(), "placementEpoch", 1, "placementRevision", 5)));
    assertFalse(
        current.matches(
            Json.object(
                "systemHost", host.toString(), "placementEpoch", 2, "placementRevision", 4)));
    assertFalse(current.matches(Json.object()));
    assertFalse(current.current(Clock.fixed(current.until(), ZoneOffset.UTC)));
    assertFalse(
        new SystemNetwork.Lease(
                new Node(node.realm(), node.node(), node.account(), node.device(), true, true),
                runtime,
                placement,
                instance,
                2,
                5,
                current.until(),
                true,
                host,
                "")
            .current(clock));
  }
}
