package auriga.resource.app;

import static auriga.resource.web.ResourceBody.*;

import auriga.common.error.AurigaException;
import auriga.common.error.ErrorCode;
import com.networknt.schema.*;
import io.grpc.Status;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.*;
import java.security.MessageDigest;
import java.util.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Exact bytes are retained separately from the display JSON. P1 deliberately denies all tools. */
public final class CatalogManifest {
  private static final SchemaRegistry REGISTRY =
      SchemaRegistry.withDefaultDialect(
          SpecificationVersion.DRAFT_2020_12,
          b ->
              b.schemaIdResolvers(
                      r ->
                          r.mapPrefix(
                              "https://auriga.example.com/contracts/",
                              "classpath:auriga/contracts/"))
                  .schemaRegistryConfig(
                      SchemaRegistryConfig.builder().formatAssertionsEnabled(true).build()));
  private static final Schema MANIFEST =
      REGISTRY.getSchema(
          SchemaLocation.of(
              "classpath:auriga/contracts/resource/package.schema.json#/$defs/UnifiedManifest"));

  private CatalogManifest() {}

  public static ObjectNode parse(byte[] raw, String name, String version, String expected) {
    var m = auriga.resource.web.ResourceBody.parse(raw, 262144, null, Set.of());
    if (!MANIFEST.validate(m).isEmpty()
        || !Set.of("plugin", "skill").contains(m.path("kind").asString())
        || !name.equals(m.path("name").asString())
        || !version.equals(m.path("version").asString())
        || !ResourceSemver.valid(version)
        || !digest(raw).equals(expected)) throw invalid();
    requireBilingualMarketFields(m);
    for (var host : m.path("permissions").path("outboundHosts")) host(host.asString());
    boolean plugin = m.path("kind").asString().equals("plugin");
    if (plugin) {
      String packageName = m.path("plugin").path("packageName").asString();
      if (packageName.equals("auriga-dsh") || packageName.startsWith("@deepseek-ai/"))
        throw invalid();
    }
    for (var runtime : m.path("runtimes")) range(text(runtime, "versionRange", 128));
    for (var a : m.path("artifacts"))
      if (!a.path("role").asString().equals("payload")
          || !a.path("arch").asString().equals("any")
          || !a.path("mediaType").asString().equals("application/gzip")
          || a.path("sizeBytes").asLong() > (plugin ? 536870912 : 5242880)) throw invalid();
    // Validate npm-style bounded comparisons; no unresolved or arbitrary expressions.
    range(text(m.path(plugin ? "plugin" : "skill"), "dshVersionRange", 128));
    return m;
  }

  private static void requireBilingualMarketFields(ObjectNode manifest) {
    var tags = manifest.path("localizedTags");
    var usage = manifest.path("usage");
    if (tags.isMissingNode() || usage.isMissingNode()) throw invalid();
    var utf8 = StandardCharsets.UTF_8.newEncoder();
    for (String locale : List.of("en", "zh-CN")) {
      if (usage.path(locale).asString().isBlank() || !utf8.canEncode(usage.path(locale).asString()))
        throw invalid();
      for (var tag : tags.path(locale)) {
        if (tag.asString().isBlank() || !utf8.canEncode(tag.asString())) throw invalid();
      }
    }
  }

  static boolean supportsLinux(JsonNode manifest) {
    if (!manifest.path("kind").asString().equals("plugin")) return true;
    String os = manifest.path("artifacts").path(0).path("os").asString();
    return os.equals("any") || os.equals("linux");
  }

  static void requireLinux(JsonNode manifest) {
    if (!supportsLinux(manifest))
      throw new AurigaException(
          ErrorCode.of("resource.platform_incompatible", 400, Status.Code.INVALID_ARGUMENT));
  }

  public static void range(String value) {
    if (value.equals("*")) return;
    for (String branch : value.split("\\|\\|", -1)) {
      if (branch.isBlank()) throw invalid();
      for (String term : branch.trim().split("\\s+")) {
        String v = term.replaceFirst("^(?:>=|<=|>|<|=|\\^|~)", "");
        if (!ResourceSemver.valid(v)) throw invalid();
      }
    }
  }

  public static String digest(byte[] raw) {
    try {
      return "sha256:" + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(raw));
    } catch (java.security.NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }

  public static String utf8(byte[] bytes) {
    try {
      return StandardCharsets.UTF_8
          .newDecoder()
          .onMalformedInput(CodingErrorAction.REPORT)
          .onUnmappableCharacter(CodingErrorAction.REPORT)
          .decode(ByteBuffer.wrap(bytes))
          .toString();
    } catch (CharacterCodingException e) {
      throw invalid();
    }
  }

  public static void path(String name) {
    if (name.isEmpty() || name.startsWith("/") || name.contains("\\") || name.contains(":"))
      throw invalid();
    for (String segment : name.split("/", -1)) {
      if (segment.isEmpty()
          || segment.equals(".")
          || segment.equals("..")
          || segment.endsWith(".")
          || segment.endsWith(" ")
          || segment.chars().anyMatch(c -> c < 32 || "<>\"|?*".indexOf(c) >= 0)) throw invalid();
      String base = segment.split("\\.", 2)[0].toUpperCase(Locale.ROOT);
      if (Set.of("CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$").contains(base)
          || base.matches("(?:COM|LPT)[1-9¹²³]")) throw invalid();
    }
  }

  public static void host(String host) {
    if (!host.equals(host.toLowerCase(Locale.ROOT)) || host.length() > 253 || host.isBlank())
      throw invalid();
    if (host.contains(":")) {
      // Numeric IPv6 only, never DNS resolution.
      if (!host.matches("[0-9a-f:]+")) throw invalid();
      try {
        if (!(java.net.InetAddress.getByName(host) instanceof java.net.Inet6Address))
          throw invalid();
      } catch (java.net.UnknownHostException e) {
        throw invalid();
      }
      return;
    }
    for (String part : host.split("\\.", -1))
      if (!part.matches("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")) throw invalid();
    if (host.matches("[0-9.]+")) {
      var parts = host.split("\\.", -1);
      if (parts.length != 4) throw invalid();
      for (var part : parts)
        if (part.length() > 3
            || (part.length() > 1 && part.startsWith("0"))
            || Integer.parseInt(part) > 255) throw invalid();
    }
  }

  public static void url(String value) {
    try {
      URI u = URI.create(value);
      if (!Set.of("http", "https").contains(u.getScheme())
          || u.getHost() == null
          || u.getRawUserInfo() != null
          || u.getRawQuery() != null
          || u.getRawFragment() != null) throw invalid();
    } catch (IllegalArgumentException e) {
      throw invalid();
    }
  }

  public static List<String> artifactDigests(JsonNode manifest) {
    var out = new TreeSet<String>();
    manifest.path("artifacts").forEach(a -> out.add(a.path("digest").asString()));
    return List.copyOf(out);
  }
}
