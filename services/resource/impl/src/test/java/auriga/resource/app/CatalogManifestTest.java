package auriga.resource.app;

import static org.junit.jupiter.api.Assertions.*;

import auriga.common.error.AurigaException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;

class CatalogManifestTest {
  @Test
  void acceptsSupportedPluginPlatformsAndRejectsWindowsForCloudActivation() {
    for (String os : List.of("any", "linux", "windows")) {
      var manifest = parsePlugin(os, "any");
      assertEquals(os, manifest.path("artifacts").path(0).path("os").asString());
      if (os.equals("windows")) {
        var error =
            assertThrows(AurigaException.class, () -> CatalogManifest.requireLinux(manifest));
        assertEquals("resource.platform_incompatible", error.errorCode().code());
      } else {
        assertDoesNotThrow(() -> CatalogManifest.requireLinux(manifest));
      }
    }
  }

  @Test
  void rejectsUnsupportedPluginOperatingSystemsAndArchitectures() {
    assertThrows(AurigaException.class, () -> parsePlugin("win32", "any"));
    assertThrows(AurigaException.class, () -> parsePlugin("linux", "amd64"));
  }

  private static tools.jackson.databind.JsonNode parsePlugin(String os, String arch) {
    byte[] raw =
        """
        {
          "schemaVersion": 1, "kind": "plugin", "name": "test-plugin", "version": "1.0.0",
          "description": {"en": "Example", "zh-CN": "Example"},
          "localizedTags": {"en": ["Example"], "zh-CN": ["Example"]},
          "usage": {"en": "Run the example.", "zh-CN": "Run the example."},
          "author": {"displayName": "Example"}, "license": "MIT",
          "permissions": {"tools": [], "outboundHosts": [], "dataAccess": []},
          "runtimes": [],
          "artifacts": [{
            "id": "payload", "role": "payload", "sizeBytes": 1, "mediaType": "application/gzip",
            "digest": "%s", "os": "%s", "arch": "%s"
          }],
          "signature": {"mode": "detached", "algorithm": "Ed25519"},
          "plugin": {"packageName": "test-plugin", "dshVersionRange": "*"}
        }
        """
            .formatted("sha256:" + "a".repeat(64), os, arch)
            .getBytes(StandardCharsets.UTF_8);
    return CatalogManifest.parse(raw, "test-plugin", "1.0.0", CatalogManifest.digest(raw));
  }
}
