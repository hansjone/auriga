package auriga.resource.app;

import tools.jackson.databind.JsonNode;

/** SemVer ranges follow the closed comparison grammar accepted by CatalogManifest. */
final class DesktopCompatibility {
  private DesktopCompatibility() {}

  static boolean compatible(JsonNode env, JsonNode manifest) {
    var payload = manifest.path("artifacts").path(0);
    for (String key : new String[] {"os", "arch"}) {
      var value = payload.path(key).asString("");
      if (!value.equals("any") && !value.equals(env.path(key).asString())) return false;
    }
    if (!matches(
        env.path("dshVersion").asString(),
        manifest.path("plugin").path("dshVersionRange").asString(""),
        true)) return false;
    for (var runtime : manifest.path("runtimes")) {
      if (!runtime.path("kind").asString().equals("node")
          || !matches(
              env.path("nodeVersion").asString(), runtime.path("versionRange").asString("")))
        return false;
    }
    return true;
  }

  private static String core(String version) {
    return version.split("[-+]", 2)[0];
  }

  static boolean prerelease(String version) {
    return version.split("\\+", 2)[0].contains("-");
  }

  static boolean matches(String version, String range) {
    return matches(version, range, false);
  }

  // dsh-app-boot checks engines.dsh with includePrerelease: true. Runtime
  // checks (Node) retain normal SemVer prerelease gating.
  private static boolean matches(String version, String range, boolean includePrerelease) {
    if (!ResourceSemver.valid(version)) return false;
    if (range.equals("*")) return true;
    for (String branch : range.split("\\|\\|", -1)) {
      boolean accepted = !branch.isBlank();
      boolean explicit = includePrerelease || !prerelease(version);
      for (String term : branch.trim().split("\\s+")) {
        String v = term.replaceFirst("^(?:>=|<=|>|<|=|\\^|~)", "");
        if (!ResourceSemver.valid(v)) return false;
        if (prerelease(v) && core(v).equals(core(version))) explicit = true;
        int cmp = ResourceSemver.compare(version, v);
        accepted &=
            switch (term.substring(0, term.length() - v.length())) {
              case ">=" -> cmp >= 0;
              case ">" -> cmp > 0;
              case "<=" -> cmp <= 0;
              case "<" -> cmp < 0;
              case "^", "~" -> cmp >= 0 && within(core(version), core(v), term.startsWith("~"));
              default -> cmp == 0;
            };
      }
      if (accepted && explicit) return true;
    }
    return false;
  }

  private static boolean within(String actual, String floor, boolean tilde) {
    var a = actual.split("\\.");
    var b = floor.split("\\.");
    if (!a[0].equals(b[0])) return false;
    if (!tilde && !b[0].equals("0")) return true;
    return a[1].equals(b[1]) && (tilde || !b[1].equals("0") || a[2].equals(b[2]));
  }
}
