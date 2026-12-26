package auriga.collab.network.keys;

import auriga.collab.app.NetworkJson;
import auriga.collab.app.NetworkSigningKeys;
import auriga.common.persistence.TenantTransactionManager;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.*;
import java.security.spec.PKCS8EncodedKeySpec;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** Per-run installation authority. Only the policy shape comes from the contract vectors. */
public final class SourceInstallation implements AutoCloseable {
  private final MsgnetKeyEncryption ring;
  private final KeyPair root;
  public final MsgnetRenewal renewal;
  private final MsgnetPrivateKeyStore secrets;
  private final JsonNode template;
  private final String realm;
  private final UUID tenant;
  private final Clock clock;

  public SourceInstallation(
      JdbcTemplate jdbc, TenantTransactionManager manager, UUID tenant, String realm, Clock clock)
      throws Exception {
    this.tenant = tenant;
    this.realm = realm;
    this.clock = clock;
    template =
        JsonMapper.builder()
            .build()
            .readTree(Path.of("contracts/network/fixtures/auto-renewal-v2-vectors.json").toFile());
    var config =
        template
            .path("boundary_cases")
            .valueStream()
            .filter(v -> "config-defaults".equals(v.path("id").asString()))
            .findFirst()
            .orElseThrow()
            .at("/input/config");
    root = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
    byte[] key = new byte[32];
    new SecureRandom().nextBytes(key);
    try {
      ring = new MsgnetKeyEncryption("bridge", Map.of("bridge", key));
    } finally {
      Arrays.fill(key, (byte) 0);
    }
    secrets = new MsgnetPrivateKeyStore(jdbc, manager, tenant, realm, ring);
    renewal =
        new MsgnetRenewal(
            jdbc,
            manager,
            tenant,
            realm,
            new MsgnetV2Verifier(tenant.toString(), realm, "bridge-root", root.getPublic()),
            secrets,
            clock,
            config);
  }

  public PublicKey rootPublic() {
    return root.getPublic();
  }

  public void install(NetworkSigningKeys keys) throws Exception {
    var input = template.at("/cases/0/input");
    var runtime = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
    var a = (ObjectNode) input.at("/publication/authority/payload").deepCopy();
    var now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
    a.put("tenant_id", tenant.toString())
        .put("realm", realm)
        .put("runtime_kid", "bridge-runtime")
        .put("not_before", now.minusSeconds(86400).toString())
        .put(
            "public_key_spki",
            Base64.getUrlEncoder()
                .withoutPadding()
                .encodeToString(runtime.getPublic().getEncoded()));
    var authority = sign(a, "NetworkRuntimeAuthority");
    var c = (ObjectNode) input.at("/latest_control/payload").deepCopy();
    c.put("tenant_id", tenant.toString()).put("realm", realm).put("issued_at", now.toString());
    c.putArray("allowed_authorities")
        .addObject()
        .put("authority_id", a.path("authority_id").asString())
        .put("authority_digest", NetworkJson.digest(authority));
    var encoded = runtime.getPrivate().getEncoded();
    try {
      renewal.install(authority, sign(c, "NetworkRootControl"), encoded);
    } finally {
      Arrays.fill(encoded, (byte) 0);
    }
    renewal.reconcile();
    renewal.reload(keys);
  }

  public KeyPair protocol(JsonNode active) throws Exception {
    if (!"protocol_response".equals(active.path("purpose").asString())
        || !"active".equals(active.path("state").asString())) throw new IllegalArgumentException();
    var bytes = secrets.read(renewal.aad(active.path("kid").asString(), "protocol_response"));
    try {
      var factory = KeyFactory.getInstance("Ed25519");
      return new KeyPair(
          factory.generatePublic(
              new java.security.spec.X509EncodedKeySpec(
                  Base64.getUrlDecoder().decode(active.path("public_key_spki").asString()))),
          factory.generatePrivate(new PKCS8EncodedKeySpec(bytes)));
    } finally {
      Arrays.fill(bytes, (byte) 0);
    }
  }

  private ObjectNode sign(JsonNode payload, String kind) throws Exception {
    var signer = Signature.getInstance("Ed25519");
    signer.initSign(root.getPrivate());
    signer.update(
        ("Auriga." + kind + ".v2\0" + MsgnetRenewal.canonical(payload))
            .getBytes(StandardCharsets.UTF_8));
    var signed = MsgnetRenewal.object();
    signed.set("payload", payload);
    signed
        .putObject("root_auth")
        .put("alg", "Ed25519")
        .put("kid", "bridge-root")
        .put("signature", Base64.getUrlEncoder().withoutPadding().encodeToString(signer.sign()));
    return signed;
  }

  @Override
  public void close() {
    ring.close();
  }
}
