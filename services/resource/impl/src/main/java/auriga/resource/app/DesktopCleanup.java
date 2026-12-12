package auriga.resource.app;

import static auriga.common.error.CommonErrors.*;
import static auriga.resource.web.ResourceBody.*;

import auriga.common.error.AurigaException;
import java.io.IOException;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** All ledger and file operations here run under the same DesktopStore lock as publication. */
final class DesktopCleanup {
  private DesktopCleanup() {}

  static Set<String> ids(ObjectNode request) {
    var ids = request.path("ids");
    if (!ids.isArray()
        || ids.isEmpty()
        || ids.size() > 100
        || !text(request, "token", 64).matches("[a-f0-9]{64}")) throw invalid();
    var selected = new HashSet<String>();
    for (var id : ids) {
      if (!id.isString()
          || !id.asString().matches("[1-9][0-9]{0,15}")
          || Long.parseLong(id.asString()) > 9007199254740991L
          || !selected.add(id.asString())) throw invalid();
    }
    return selected;
  }

  static void check(ObjectNode preview, ObjectNode request, Set<String> ids) {
    if (!preview.path("token").equals(request.path("token"))) throw new AurigaException(CONFLICT);
    int matched = 0;
    for (var item : preview.path("items")) {
      if (!ids.contains(item.path("id").asString())) continue;
      if (!Set.of("available", "failed").contains(item.path("status").asString()))
        throw new AurigaException(CONFLICT);
      matched++;
    }
    if (matched != ids.size()) throw new AurigaException(NOT_FOUND);
  }

  private static String digest(JsonNode item) {
    String digest = item.path("manifest").path("sha256").asString("");
    if (!digest.matches("[a-f0-9]{64}")) throw new AurigaException(UNAVAILABLE);
    return digest;
  }

  private static long size(Path root, String digest) {
    try {
      var attributes =
          Files.readAttributes(
              root.resolve(digest + DesktopReleases.BLOB_SUFFIX),
              BasicFileAttributes.class,
              LinkOption.NOFOLLOW_LINKS);
      return attributes.isRegularFile() ? attributes.size() : 0;
    } catch (IOException e) {
      return 0;
    }
  }

  static ObjectNode preview(Path root, ObjectNode state, Set<Long> current) {
    var result = JSON.createObjectNode();
    var rows = result.putArray("items");
    var sizes = new HashMap<String, Long>();
    var references = new HashMap<String, Integer>();
    var protectedFiles = new HashSet<String>();
    for (var item : state.path("items")) {
      if ("cleaned".equals(item.path("cleanup").asString(""))) continue;
      var digest = digest(item);
      sizes.computeIfAbsent(digest, key -> size(root, key));
      references.merge(digest, 1, Integer::sum);
      if (current.contains(item.path("manifest").path("sequence").asLong())
          || "pending".equals(item.path("cleanup").asString(""))) protectedFiles.add(digest);
    }
    for (var item : state.path("items")) {
      long sequence = item.path("manifest").path("sequence").asLong();
      boolean blocked = current.contains(sequence);
      String status = blocked ? "blocked" : item.path("cleanup").asString("available");
      var row =
          rows.addObject()
              .put("id", Long.toString(sequence))
              .put("status", status)
              .put("installationCount", 0)
              .put("sizeBytes", 0);
      var reasons = row.putArray("reasons");
      if (blocked) reasons.add("current");
      var files = row.putArray("files");
      if ("cleaned".equals(status)) continue;
      String digest = digest(item);
      row.put("sizeBytes", sizes.get(digest));
      files
          .addObject()
          .put("digest", digest)
          .put("sizeBytes", sizes.get(digest))
          .put("references", references.get(digest));
    }
    long total = 0, reclaimable = 0;
    for (var entry : sizes.entrySet()) {
      total += entry.getValue();
      if (!protectedFiles.contains(entry.getKey())) reclaimable += entry.getValue();
    }
    result.put("totalBytes", total).put("reclaimableBytes", reclaimable);
    // Audit export changes are unrelated. Bind withdrawals and signed history as well as space.
    return result.put(
        "token", ResourceOperations.hash(state.path("items").toString() + "\n" + result));
  }

  static void collect(Path root, ObjectNode state) {
    var keep = new HashSet<String>();
    var jobs = new HashMap<String, List<ObjectNode>>();
    for (var item : state.path("items")) {
      String status = item.path("cleanup").asString("");
      if ("cleaned".equals(status)) continue;
      if (item.path("withdrawn").asBoolean() && Set.of("pending", "failed").contains(status))
        jobs.computeIfAbsent(digest(item), key -> new ArrayList<>()).add((ObjectNode) item);
      else keep.add(digest(item)); // Includes ordinary withdrawals and newly published references.
    }
    jobs.forEach(
        (digest, items) -> {
          boolean done =
              keep.contains(digest)
                  || deleteBlob(root.resolve(digest + DesktopReleases.BLOB_SUFFIX));
          for (var item : items) item.put("cleanup", done ? "cleaned" : "failed");
        });
  }

  private static boolean deleteBlob(Path file) {
    try {
      if (Files.notExists(file, LinkOption.NOFOLLOW_LINKS)) return true;
      if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) return false;
      Files.deleteIfExists(file);
      return true;
    } catch (IOException e) {
      return false;
    }
  }
}
