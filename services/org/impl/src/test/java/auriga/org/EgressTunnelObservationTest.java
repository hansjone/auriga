package auriga.org;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class EgressTunnelObservationTest {
  @Test
  void projectsOnlyTheMatchingHeartbeat(@TempDir Path directory) throws Exception {
    var file = directory.resolve("report.json.exit");
    var tenant = UUID.randomUUID();
    String digest = "a".repeat(64);
    String reportedAt = "2026-12-26T00:00:01.123456Z";
    var status = OrgJson.object("savedVersion", "3", "nodeId", "primary", "reportedAt", reportedAt);
    var sample =
        OrgJson.object(
            "tenantId",
            tenant.toString(),
            "version",
            3,
            "nodeId",
            "primary",
            "digest",
            digest,
            "reportedAt",
            reportedAt,
            "observedAt",
            "2026-12-26T00:00:00Z",
            "tunnels",
            2,
            "scope",
            "private",
            "family",
            "ipv4");
    EgressTunnelObservation.append(status, file, tenant, digest);
    assertFalse(status.has("lastTunnel"));
    Files.writeString(file, sample.toString());
    var valid = status.deepCopy();
    EgressTunnelObservation.append(valid, file, tenant, digest);
    var tunnel = valid.path("lastTunnel");
    assertEquals(4, tunnel.size());
    assertEquals("2", tunnel.path("tunnels").asString());
    assertEquals("ipv4", tunnel.path("family").asString());
    for (var key :
        List.of(
            "tenantId",
            "nodeId",
            "reportedAt",
            "digest",
            "family",
            "scope",
            "tunnels",
            "version",
            "observedAt")) {
      Files.writeString(file, sample.deepCopy().put(key, "not-valid").toString());
      EgressTunnelObservation.append(status, file, tenant, digest);
      assertFalse(status.has("lastTunnel"), key);
    }
    for (String invalid :
        List.of(
            "{}",
            "{",
            "x".repeat(1025),
            sample.deepCopy().put("observedAt", "2027-01-01T00:00:00Z").toString(),
            sample.deepCopy().put("reportedAt", "2026-12-26T00:00:01Z").toString(),
            sample.deepCopy().put("tunnels", 0).toString(),
            sample.deepCopy().put("version", 2).toString(),
            sample.deepCopy().put("target", "not-public").toString())) {
      Files.writeString(file, invalid);
      EgressTunnelObservation.append(status, file, tenant, digest);
      assertFalse(status.has("lastTunnel"));
    }
  }
}
