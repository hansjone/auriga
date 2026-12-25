package auriga.resource.app;

import static auriga.resource.web.ResourceBody.JSON;
import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class DesktopCompatibilityTest {
  @Test
  void boundedRangesHonorPrereleasesAndZeroMajor() {
    assertTrue(DesktopCompatibility.matches("0.3.0-rc.3", ">=0.3.0-rc.2 <0.4.0"));
    assertFalse(DesktopCompatibility.matches("0.3.0-rc.3", ">=0.2.0"));
    assertFalse(DesktopCompatibility.matches("0.3.0", "^0.2.0"));
    assertFalse(DesktopCompatibility.matches("0.0.3", "^0.0.2"));
    assertTrue(DesktopCompatibility.matches("0.0.2+build", "^0.0.2"));
    assertTrue(DesktopCompatibility.matches("1.2.9", "=0.1.0 || ~1.2.0"));
    assertFalse(DesktopCompatibility.matches("1.3.0", "~1.2.0"));
    assertTrue(DesktopCompatibility.matches("10.1.0", ">=9.0.0"));
    assertFalse(DesktopCompatibility.matches("0.3.0", "garbage"));
  }

  @Test
  void rejectsUnknownRuntimesAndIncompatiblePlatforms() {
    var env =
        JSON.createObjectNode()
            .put("os", "windows")
            .put("arch", "x64")
            .put("dshVersion", "0.3.0-rc.3")
            .put("nodeVersion", "24.22.3");
    var m = JSON.createObjectNode();
    m.putObject("plugin").put("dshVersionRange", ">=0.3.0-rc.3");
    var a = m.putArray("artifacts").addObject().put("os", "any").put("arch", "any");
    var rt = m.putArray("runtimes").addObject().put("kind", "node").put("versionRange", ">=22.0.0");
    assertTrue(DesktopCompatibility.compatible(env, m));
    var plugin = (tools.jackson.databind.node.ObjectNode) m.path("plugin");
    for (String range : new String[] {">=0.2.1-rc.3", ">=0.2.1-rc2 <0.4.0-0", "^0.3.0-rc.1"}) {
      plugin.put("dshVersionRange", range);
      assertTrue(DesktopCompatibility.compatible(env, m), range);
    }
    for (String range : new String[] {">=0.3.0", "^0.2.1-rc.3", "<0.3.0-0"}) {
      plugin.put("dshVersionRange", range);
      assertFalse(DesktopCompatibility.compatible(env, m), range);
    }
    plugin.put("dshVersionRange", ">=0.2.1-rc.3");
    env.put("nodeVersion", "24.22.3-rc.1");
    assertFalse(DesktopCompatibility.compatible(env, m));
    env.put("nodeVersion", "24.22.3");
    a.put("os", "linux");
    assertFalse(DesktopCompatibility.compatible(env, m));
    a.put("os", "windows");
    rt.put("kind", "python");
    assertFalse(DesktopCompatibility.compatible(env, m));
    rt.put("kind", "node").put("versionRange", ">=25.0.0");
    assertFalse(DesktopCompatibility.compatible(env, m));
  }
}
