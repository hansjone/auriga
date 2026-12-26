package auriga.org;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import tools.jackson.databind.node.ObjectNode;

/** Optional observation from the trusted exit volume. Never determines whether a policy applied. */
final class EgressTunnelObservation {
  private EgressTunnelObservation() {}

  static void append(ObjectNode status, Path file, UUID tenant, String digest) {
    if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) return;
    try (var input = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
      var bytes = input.readNBytes(1025);
      if (bytes.length > 1024) return;
      var sample = OrgJson.MAPPER.readTree(bytes);
      var version = sample.path("version");
      var tunnels = sample.path("tunnels");
      var family = sample.path("family").asString("");
      var scope = sample.path("scope").asString("");
      if (!sample.isObject()
          || sample.size() != 9
          || !tenant.toString().equals(sample.path("tenantId").asString(""))
          || !digest.equals(sample.path("digest").asString(""))
          || !status.path("nodeId").equals(sample.path("nodeId"))
          || !version.isIntegralNumber()
          || !version.canConvertToLong()
          || !Long.toString(version.asLong()).equals(status.path("savedVersion").asString())
          || !Set.of("ipv4", "ipv6").contains(family)
          || !Set.of("private", "global", "other").contains(scope)
          || !tunnels.isIntegralNumber()
          || !tunnels.canConvertToLong()
          || tunnels.asLong() < 1) return;
      var reported = Instant.parse(sample.path("reportedAt").asString(""));
      var observed = Instant.parse(sample.path("observedAt").asString(""));
      if (!reported.equals(Instant.parse(status.path("reportedAt").asString()))
          || observed.isAfter(reported)) return;
      status.set(
          "lastTunnel",
          OrgJson.object(
              "family",
              family,
              "scope",
              scope,
              "tunnels",
              Long.toString(tunnels.asLong()),
              "observedAt",
              observed.toString()));
    } catch (IOException | RuntimeException ignored) {
      // No matching, valid sample. Do not expose the raw data or change the receipt.
    }
  }
}
