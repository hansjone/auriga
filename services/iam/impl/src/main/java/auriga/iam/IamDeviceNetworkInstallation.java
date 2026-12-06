package auriga.iam;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashSet;
import org.springframework.core.env.Environment;
import tools.jackson.databind.node.ObjectNode;

/** Exposes only public pins from the read-only installation projection. */
final class IamDeviceNetworkInstallation {
  private static final int MAX_BYTES = 8192;
  private static final String INSTALLATION_PROPERTY =
      "auriga.workspace.managed-network-installation-file";
  private final Environment env;

  IamDeviceNetworkInstallation(Environment env) {
    this.env = env;
  }

  ObjectNode read(IamNetworkAuthority.DeviceNetworkScope scope) {
    String file = env.getProperty(INSTALLATION_PROPERTY);
    if (file == null || file.isBlank()) throw new AurigaException(CommonErrors.NOT_FOUND);
    try {
      Path path = Path.of(file);
      if (!path.isAbsolute() || !Files.isRegularFile(path, NOFOLLOW_LINKS))
        throw new IOException("Missing installation projection");
      byte[] input;
      try (var in = Files.newInputStream(path, NOFOLLOW_LINKS)) {
        input = in.readNBytes(MAX_BYTES + 1);
      }
      if (input.length > MAX_BYTES) throw new IOException("Oversized installation projection");
      return project((ObjectNode) Json.MAPPER.readTree(input), scope);
    } catch (IOException | GeneralSecurityException | RuntimeException invalid) {
      if (invalid instanceof AurigaException known) throw known;
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    }
  }

  private static ObjectNode project(ObjectNode source, IamNetworkAuthority.DeviceNetworkScope scope)
      throws GeneralSecurityException {
    var projection = source.path("network");
    if (!scope.realm().equals(Json.string(projection, "realm")))
      throw new AurigaException(CommonErrors.NOT_FOUND);
    String origin = Json.string(source, "platformOrigin");
    URI url = URI.create(origin);
    String wss = "wss://" + url.getRawAuthority() + "/net/v1/ws";
    if (!"https".equals(url.getScheme())
        || url.getHost() == null
        || url.getUserInfo() != null
        || url.getPort() == 0
        || url.getPort() > 65535
        || !origin.equals("https://" + url.getRawAuthority())
        || !origin.equals(Json.string(source, "issuer"))
        || !wss.equals(Json.string(projection, "wssUrl")))
      throw new IllegalArgumentException("Invalid public network ingress");

    var input = projection.path("roots");
    if (!input.isArray() || input.isEmpty() || input.size() > 16)
      throw new IllegalArgumentException("Missing network trust roots");
    var kids = new HashSet<String>();
    var keys = KeyFactory.getInstance("Ed25519");
    var roots = Json.MAPPER.createArrayNode();
    for (var root : input) {
      String kid = Json.string(root, "kid");
      String spki = Json.string(root, "public_key_spki");
      if (!kid.matches("[A-Za-z0-9._-]{1,128}")
          || !kids.add(kid)
          || !spki.matches("[A-Za-z0-9_-]{59}"))
        throw new IllegalArgumentException("Invalid network trust root");
      byte[] bytes = Base64.getUrlDecoder().decode(spki);
      if (!Base64.getUrlEncoder().withoutPadding().encodeToString(bytes).equals(spki)
          || !Arrays.equals(bytes, keys.generatePublic(new X509EncodedKeySpec(bytes)).getEncoded()))
        throw new IllegalArgumentException("Invalid network trust root");
      roots.add(Json.object("kid", kid, "public_key_spki", spki));
    }
    return Json.object(
        "schemaVersion", 1,
        "tenant", scope.tenant(),
        "device", scope.device(),
        "platformOrigin", origin,
        "network", Json.object("realm", scope.realm(), "wssUrl", wss, "roots", roots));
  }
}
