package auriga.resource.app;

import static auriga.resource.web.ResourceBody.*;

import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.common.persistence.UuidV7;
import java.io.IOException;
import java.util.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/** One request-scoped vocabulary. Package manifests retain the author's original labels. */
final class CatalogVocabulary {
  private static final ObjectNode DEFAULTS = defaults();
  final ObjectNode data;
  final Map<String, ObjectNode> categories = new LinkedHashMap<>();
  private final Map<String, ObjectNode> tags = new LinkedHashMap<>();
  private final Map<String, ObjectNode> aliases = new HashMap<>();

  private static ObjectNode defaults() {
    try (var input = CatalogVocabulary.class.getResourceAsStream("/catalog-taxonomy.json")) {
      return (ObjectNode) JSON.readTree(input);
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
  }

  CatalogVocabulary(JsonNode stored) {
    data = stored == null ? DEFAULTS.deepCopy() : (ObjectNode) stored;
    for (var row : data.path("categories"))
      categories.put(row.path("id").asString(), (ObjectNode) row);
    for (var row : data.path("tags")) tags.put(row.path("id").asString(), (ObjectNode) row);
    index();
  }

  static AurigaException conflict() {
    return new AurigaException(CommonErrors.CONFLICT);
  }

  static boolean validId(String value) {
    return value.matches("[a-z0-9-]{1,64}");
  }

  static String id(JsonNode node) {
    if (!node.isString() || !validId(node.asString())) throw invalid();
    return node.asString();
  }

  private static String fold(String label) {
    return label.strip().toLowerCase(Locale.ROOT);
  }

  private static List<String> terms(JsonNode tag) {
    var terms = new ArrayList<String>();
    terms.add(tag.path("zh").asString());
    terms.add(tag.path("en").asString());
    tag.path("aliases").forEach(alias -> terms.add(alias.asString()));
    return terms;
  }

  private void index() {
    aliases.clear();
    for (var tag : tags.values()) {
      for (String term : terms(tag)) {
        var old = aliases.putIfAbsent(fold(term), tag);
        if (old != null && old != tag) throw conflict();
      }
    }
  }

  String label(String value, String locale) {
    var tag = aliases.get(fold(value));
    return tag == null ? value : tag.path("en".equals(locale) ? "en" : "zh").asString();
  }

  Set<String> matches(String value, boolean substring) {
    var result = new HashSet<String>();
    String needle = fold(value);
    for (var tag : tags.values()) {
      var names = terms(tag).stream().map(CatalogVocabulary::fold).toList();
      if (names.stream().anyMatch(name -> substring ? name.contains(needle) : name.equals(needle)))
        result.addAll(names);
    }
    return result;
  }

  static ObjectNode category(ObjectNode category) {
    var out = category.deepCopy();
    out.remove(List.of("enabled", "sort"));
    return out;
  }

  static ObjectNode rawTags(JsonNode manifest, String kind) {
    var result = JSON.createObjectNode();
    var legacy = manifest.path(kind).path("tags");
    if (!legacy.isArray()) legacy = manifest.path("tags");
    for (String locale : List.of("en", "zh-CN")) {
      var fields = manifest.path("localizedTags").path(locale);
      var out = result.putArray(locale);
      for (var item : fields.isArray() ? fields : legacy)
        if (item.isString() && !item.asString().isBlank()) out.add(item.asString());
    }
    return result;
  }

  private static boolean validDisplay(String value) {
    return !value.isBlank()
        && value.equals(value.strip())
        && !value.contains(",")
        && !value.contains("\uFF0C")
        && !Character.isSpaceChar(value.codePointAt(0))
        && !Character.isSpaceChar(value.codePointBefore(value.length()))
        && value.codePoints().noneMatch(Character::isISOControl);
  }

  void decorate(ObjectNode pack, JsonNode ids, JsonNode manifest, boolean includeCategories) {
    if (includeCategories) {
      var out = pack.putArray("categories");
      for (var key : ids) {
        var entry = categories.get(key.asString());
        if (entry != null && entry.path("enabled").asBoolean()) out.add(category(entry));
      }
    }
    var raw = rawTags(manifest, pack.path("kind").asString());
    var synonyms = new LinkedHashSet<String>();
    boolean valid = true;
    var localized = JSON.createObjectNode();
    boolean changed = false;
    for (String locale : List.of("en", "zh-CN")) {
      var labels = new LinkedHashSet<String>();
      for (var label : raw.path(locale)) {
        var tag = aliases.get(fold(label.asString()));
        if (includeCategories && tag != null)
          tag.path("aliases").forEach(a -> synonyms.add(a.asString()));
        var mapped = label(label.asString(), locale);
        valid &= validDisplay(mapped) && mapped.codePointCount(0, mapped.length()) <= 32;
        changed |= !mapped.equals(label.asString());
        labels.add(mapped);
      }
      valid &= !labels.isEmpty() && labels.size() <= 5;
      localized.set(locale, JSON.valueToTree(labels));
    }
    if (!synonyms.isEmpty()) pack.set("tagAliases", JSON.valueToTree(synonyms));
    if (manifest.has("localizedTags") || (valid && changed)) pack.set("localizedTags", localized);
  }

  void validateCategories(JsonNode ids) {
    if (!ids.isArray() || ids.isEmpty() || ids.size() > 2) throw invalid();
    var unique = new HashSet<String>();
    for (var item : ids) {
      String key = id(item);
      if (!unique.add(key)) throw invalid();
      var category = categories.get(key);
      if (category == null || !category.path("enabled").asBoolean()) throw conflict();
    }
  }

  private static String name(JsonNode body, String field, int max) {
    String value = text(body, field, max);
    if (!validDisplay(value)) throw invalid();
    return value;
  }

  private static ObjectNode require(Map<String, ObjectNode> entries, String key) {
    var value = entries.get(key);
    if (value == null) throw conflict();
    return value;
  }

  static void fields(ObjectNode body, String... fields) {
    if (!Set.of(fields).containsAll(body.propertyNames())) throw invalid();
  }

  void save(ObjectNode body, boolean isCategory) {
    var entries = isCategory ? categories : tags;
    String key = body.has("id") ? id(body.path("id")) : UuidV7.next().toString();
    if (body.has("id")) require(entries, key);
    int max = isCategory ? 64 : 32;
    var entry =
        JSON.createObjectNode()
            .put("id", key)
            .put("zh", name(body, "zh", max))
            .put("en", name(body, "en", max));
    if (isCategory) {
      fields(body, "action", "id", "zh", "en", "icon", "sort", "enabled");
      var sort = body.path("sort");
      if (!sort.isIntegralNumber()
          || !sort.canConvertToInt()
          || sort.asInt() < 0
          || !body.path("enabled").isBoolean()) throw invalid();
      var icon = body.path("icon");
      entry
          .put("sort", sort.asInt())
          .put("enabled", body.path("enabled").asBoolean())
          .put("icon", icon.isString() && icon.asString().isEmpty() ? "" : name(body, "icon", 32));
      for (var other : entries.values()) {
        if (key.equals(other.path("id").asString())) continue;
        for (String field : List.of("en", "zh"))
          if (fold(entry.path(field).asString()).equals(fold(other.path(field).asString())))
            throw conflict();
      }
    } else {
      fields(body, "action", "id", "zh", "en", "aliases");
      var supplied = body.path("aliases");
      if (!supplied.isArray() || supplied.size() > 32) throw invalid();
      var unique = new HashSet<String>();
      var values = entry.putArray("aliases");
      for (var item : supplied) {
        String value = name(JSON.createObjectNode().set("value", item), "value", 32);
        if (!unique.add(fold(value))) throw invalid();
        values.add(value);
      }
      // The old spelling is still present in immutable package manifests after a rename.
      if (body.has("id")) {
        for (String field : List.of("zh", "en")) unique.add(fold(entry.path(field).asString()));
        for (String field : List.of("zh", "en")) {
          String previous = entries.get(key).path(field).asString();
          if (unique.add(fold(previous))) values.add(previous);
        }
        if (values.size() > 32) throw conflict();
      }
    }
    entries.put(key, entry);
    sync();
  }

  void merge(ObjectNode body, boolean isCategory) {
    fields(body, "action", "id", "targetId");
    var entries = isCategory ? categories : tags;
    String key = id(body.path("id")), target = id(body.path("targetId"));
    if (key.equals(target)) throw invalid();
    var source = require(entries, key);
    var destination = require(entries, target);
    if (isCategory) {
      if (!destination.path("enabled").asBoolean()) throw conflict();
    } else {
      var names = new HashSet<String>();
      terms(destination).forEach(value -> names.add(fold(value)));
      var aliases = (ArrayNode) destination.get("aliases");
      for (var value : terms(source)) if (names.add(fold(value))) aliases.add(value);
      if (aliases.size() > 32) throw conflict();
    }
    entries.remove(key);
    sync();
  }

  private void sync() {
    index();
    var sorted = data.putArray("categories");
    categories.values().stream()
        .sorted(Comparator.comparingInt(c -> c.path("sort").asInt()))
        .forEach(sorted::add);
    data.set("tags", JSON.valueToTree(tags.values()));
  }
}
