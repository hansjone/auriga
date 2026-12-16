package auriga.iam;

import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.*;

final class NetworkInstallationProof {
  private NetworkInstallationProof() {}

  static void verify(DeviceAccessAuthority.Identity identity, String key, String proof) {
    try {
      byte[] raw = decode(key, 32);
      byte[] spki =
          HexFormat.of().parseHex("302a300506032b6570032100" + HexFormat.of().formatHex(raw));
      var verifier = Signature.getInstance("Ed25519");
      verifier.initVerify(
          KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(spki)));
      verifier.update(
          ("auriga-network-register-v1\n" + identity.tenant() + "\n" + identity.device())
              .getBytes(StandardCharsets.UTF_8));
      if (verifier.verify(decode(proof, 64))) return;
    } catch (GeneralSecurityException | IllegalArgumentException invalid) {
      // Invalid or noncanonical client inputs have the same denial as a failed proof.
    }
    throw new AurigaException(CommonErrors.FORBIDDEN);
  }

  private static byte[] decode(String value, int bytes) {
    if (value.length() != (bytes * 8 + 5) / 6) throw new IllegalArgumentException();
    byte[] result = Base64.getUrlDecoder().decode(value);
    if (result.length != bytes
        || !Base64.getUrlEncoder().withoutPadding().encodeToString(result).equals(value))
      throw new IllegalArgumentException();
    return result;
  }
}
