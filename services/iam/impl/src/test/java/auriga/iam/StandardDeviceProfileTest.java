package auriga.iam;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.iam.api.EffectivePermissionsProvider;
import java.time.*;
import java.util.*;
import java.util.function.Supplier;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import tools.jackson.databind.node.ObjectNode;

/**
 * Profile projection and source recheck tests. Access verification is isolated with a spy;
 * StandardDevicePostgresTest owns full signed-device/online-authority integration.
 */
class StandardDeviceProfileTest {
  final UUID tenant = UUID.randomUUID();
  final String account = UUID.randomUUID().toString(),
      deviceId = UUID.randomUUID().toString(),
      provider = UUID.randomUUID().toString(),
      sessionId = UUID.randomUUID().toString();
  final Clock clock = Clock.fixed(Instant.parse("2026-11-15T00:00:00Z"), ZoneOffset.UTC);
  final Instant expires = clock.instant().plusSeconds(300);
  final IamStore store = mock(IamStore.class);
  final SessionManager sessions = mock(SessionManager.class);
  StandardDevices devices;
  ObjectNode accountRow, device;

  @BeforeEach
  void setup() {
    var client =
        new OAuthClient(
            "desktop-example",
            tenant,
            null,
            Set.of(),
            Set.of("auriga.connect"),
            Set.of(OAuthProvider.DEVICE, "refresh_token"),
            true);
    devices =
        spy(
            new StandardDevices(
                store,
                sessions,
                mock(TokenService.class),
                clock,
                Map.of(client.id(), client),
                mock(EffectivePermissionsProvider.class)));
    doReturn(new DeviceAccessAuthority.Identity(tenant.toString(), account, deviceId, expires))
        .when(devices)
        .access("platform-device", "auriga", null);
    when(store.tx(any())).thenAnswer(i -> ((Supplier<?>) i.getArgument(0)).get());
    var session =
        Json.object(
            "sessionId",
            sessionId,
            "accountId",
            account,
            "providerId",
            provider,
            "audience",
            "portal",
            "expiresAt",
            expires.toString(),
            "idleExpiresAt",
            expires.toString());
    when(sessions.activeById(sessionId)).thenReturn(session);
    device =
        Json.object(
            "deviceId",
            deviceId,
            "accountId",
            account,
            "providerId",
            provider,
            "sessionId",
            sessionId,
            "authorizationMode",
            "standard_device",
            "clientId",
            client.id(),
            "scope",
            "auriga.connect",
            "expiresAt",
            expires.toString(),
            "revoked",
            false);
    when(store.get(eq("device"), eq(deviceId), anyBoolean())).thenReturn(device);
    when(store.get("idp_provider", provider, false)).thenReturn(Json.object("enabled", true));
    accountRow = Json.object("status", "active", "displayName", "Current name", "email", "private");
    when(store.get("account", account, false)).thenReturn(accountRow);
  }

  ObjectNode profile() {
    return TenantContext.call(tenant, () -> devices.profile("platform-device"));
  }

  @Test
  void profileReadsOnlyCurrentAccountFieldsWithoutBrowserSessionOrTouch() {
    var result = profile();
    assertEquals(
        Json.object(
            "account",
            Json.object(
                "id", account, "tenantId", tenant.toString(), "displayName", "Current name")),
        result);
    accountRow.put("displayName", "New name");
    assertEquals("New name", profile().path("account").path("displayName").asString());
    verify(sessions, never()).touchNativeSession(anyString());
    verify(devices, times(2)).access("platform-device", "auriga", null);
  }

  @Test
  void staleSourceAndDisabledOrMissingAccountFailClosed() {
    accountRow.put("status", "disabled");
    assertThrows(AurigaException.class, this::profile);
    accountRow.put("status", "active");
    device.put("revoked", true);
    assertThrows(AurigaException.class, this::profile);
    device.put("revoked", false);
    when(sessions.activeById(sessionId)).thenReturn(null);
    assertThrows(AurigaException.class, this::profile);
  }

  @ParameterizedTest
  @ValueSource(strings = {"https://profile.example.com/avatar.png", "http://192.0.2.10/avatar.png"})
  void profileIncludesOnlySafeHttpAvatar(String avatar) {
    accountRow.put("avatarUrl", avatar);
    assertEquals(avatar, profile().path("account").path("avatarUrl").asString());
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "javascript:alert(1)",
        "data:image/png;base64,a",
        "file:///avatar.png",
        "//profile.example.com/avatar.png",
        "https://alice:secret@example.com/avatar",
        "https://example.com/\\avatar",
        "https://example.com/<avatar>",
        "https://example.com/white space",
        "https://example.com/avatar#fragment",
        "https://example.com:70000/avatar"
      })
  void profileOmitsUnsafeAvatarWithoutLosingIdentity(String avatar) {
    accountRow.put("avatarUrl", avatar);
    var result = profile().path("account");
    assertEquals(account, result.path("id").asString());
    assertFalse(result.has("avatarUrl"));
  }

  @Test
  void invalidAccessAndOversizedNameNeverReturnProfile() {
    accountRow.put("displayName", "x".repeat(257));
    assertThrows(AurigaException.class, this::profile);
    doReturn(null).when(devices).access("platform-device", "auriga", null);
    assertThrows(AurigaException.class, this::profile);
  }

  @Test
  void controllerUsesOnlyBearerRejectsSelectorsAndDuplicatesAndSetsNoStore() {
    var oauth = mock(OAuthProvider.class);
    when(oauth.standardDevices()).thenReturn(devices);
    var requests = mock(RequestIdentity.class);
    when(requests.call(any(), any()))
        .thenAnswer(i -> TenantContext.call(tenant, () -> ((Supplier<?>) i.getArgument(1)).get()));
    var controller = new StandardDeviceController(oauth, requests);
    var request = new MockHttpServletRequest();
    request.addHeader("Authorization", "Bearer platform-device");
    var response = new MockHttpServletResponse();
    assertEquals(
        account, controller.profile(request, response).path("account").path("id").asString());
    assertEquals("no-store", response.getHeader("Cache-Control"));
    assertEquals(0, response.getCookies().length);
    request.addParameter("deviceId", UUID.randomUUID().toString());
    assertThrows(AurigaException.class, () -> controller.profile(request, response));
    request.removeParameter("deviceId");
    request.addHeader("Authorization", "Bearer another-device");
    assertThrows(AurigaException.class, () -> controller.profile(request, response));
  }
}
