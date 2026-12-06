package auriga.iam;

import static org.junit.jupiter.api.Assertions.*;

import auriga.common.error.AurigaException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPairGenerator;
import java.util.Base64;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.env.MockEnvironment;
import tools.jackson.databind.node.ObjectNode;

class IamDeviceNetworkInstallationTest {
  @TempDir Path temp;
  Path file;
  String spki;
  IamDeviceNetworkInstallation installation;
  final IamNetworkAuthority.DeviceNetworkScope scope =
      new IamNetworkAuthority.DeviceNetworkScope(
          "d241cd6e-57c4-4352-8c21-f18fba3a5bc2", "d51752e1-e429-4b75-a233-c2e631e1df38", "13");

  @BeforeEach
  void createProjectionPath() throws Exception {
    file = temp.resolve("managed-network.json");
    spki =
        Base64.getUrlEncoder()
            .withoutPadding()
            .encodeToString(
                KeyPairGenerator.getInstance("Ed25519").generateKeyPair().getPublic().getEncoded());
    installation =
        new IamDeviceNetworkInstallation(
            new MockEnvironment()
                .withProperty(
                    "auriga.workspace.managed-network-installation-file", file.toString()));
  }

  @Test
  void returnsOnlyKnownPublicFieldsBoundToCurrentDevice() throws Exception {
    var document = projection("13", "wss://portal.example.com/net/v1/ws", spki);
    document.put("credential", "sentinel");
    ((ObjectNode) document.path("network").path("roots").get(0)).put("other", "sentinel");
    Files.writeString(file, document.toString());
    var response = installation.read(scope);
    assertEquals(scope.tenant(), response.path("tenant").asString());
    assertEquals(scope.device(), response.path("device").asString());
    assertEquals("13", response.path("network").path("realm").asString());
    assertEquals("https://portal.example.com", response.path("platformOrigin").asString());
    assertEquals(
        spki, response.path("network").path("roots").get(0).path("public_key_spki").asString());
    assertFalse(response.toString().contains("sentinel"));
  }

  @Test
  void refusesDifferentRealmWssOriginAndInvalidKeys() throws Exception {
    String wss = "wss://portal.example.com/net/v1/ws";
    Files.writeString(file, projection("1", wss, spki).toString());
    check("common.not_found");
    Files.writeString(file, projection("13", "wss://other.example.com/net/v1/ws", spki).toString());
    check("common.unavailable");
    Files.writeString(file, projection("13", wss, "A".repeat(59)).toString());
    check("common.unavailable");
  }

  @Test
  void refusesMissingOrOversizedMaterial() throws Exception {
    check("common.unavailable");
    Files.writeString(file, " ".repeat(8193));
    check("common.unavailable");
    var absent = new IamDeviceNetworkInstallation(new MockEnvironment());
    assertEquals(
        "common.not_found",
        assertThrows(AurigaException.class, () -> absent.read(scope)).errorCode().code());
  }

  void check(String code) {
    assertEquals(
        code,
        assertThrows(AurigaException.class, () -> installation.read(scope)).errorCode().code());
  }

  ObjectNode projection(String realm, String wss, String key) {
    var roots =
        Json.MAPPER.createArrayNode().add(Json.object("kid", "test-root", "public_key_spki", key));
    return Json.object(
        "platformOrigin", "https://portal.example.com",
        "issuer", "https://portal.example.com",
        "network", Json.object("realm", realm, "wssUrl", wss, "roots", roots));
  }
}
