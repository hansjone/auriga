package auriga.resource.app;

import static auriga.resource.web.ResourceBody.JSON;
import static org.junit.jupiter.api.Assertions.*;

import auriga.common.error.AurigaException;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.node.ObjectNode;

class CatalogVocabularyTest {
  @Test
  void builtinsAreTenantLocalAndBilingual() {
    var vocabulary = new CatalogVocabulary(null);
    assertEquals(13, vocabulary.categories.size());
    assertEquals("演示文稿", vocabulary.label("pptX", "zh-CN"));
    assertEquals("theme", vocabulary.label("皮肤", "en"));
    assertEquals("pdf", vocabulary.label("PDF", "en"));
    assertTrue(vocabulary.matches("power", true).contains("演示文稿"));
    assertTrue(vocabulary.matches("ppt", false).contains("presentation"));
    assertEquals("unlisted", vocabulary.label("unlisted", "en"));
    var body =
        JSON.createObjectNode()
            .put("action", "saveCategory")
            .put("id", "search")
            .put("zh", "新分类")
            .put("en", "Custom")
            .put("sort", 0)
            .put("enabled", false)
            .put("icon", "");
    vocabulary.save(body, true);
    assertFalse(vocabulary.categories.get("search").path("enabled").asBoolean());
    assertTrue(new CatalogVocabulary(null).categories.get("search").path("enabled").asBoolean());
    for (var invalid :
        List.of(
            List.of(),
            List.of("search"),
            List.of("missing"),
            List.of("automation", "automation"),
            List.of("knowledge", "development", "automation"))) {
      assertThrows(
          AurigaException.class, () -> vocabulary.validateCategories(JSON.valueToTree(invalid)));
    }
    vocabulary.validateCategories(JSON.valueToTree(List.of("knowledge", "automation")));
    assertThrows(AurigaException.class, () -> vocabulary.save(body.put("sort", -1), true));
  }

  @Test
  void renameKeepsManifestSpellingsSearchable() {
    var vocab = new CatalogVocabulary(null);
    var edit =
        (ObjectNode)
            JSON.readTree(
                """
                {"action":"saveTag","id":"testing","zh":"Test Cases","en":"test-cases","aliases":[]}
                """);
    vocab.save(edit, false);
    assertEquals("test-cases", vocab.label("testing", "en"));
    assertTrue(vocab.matches("testing", false).contains("test-cases"));
    assertThrows(AurigaException.class, () -> vocab.save(edit.put("zh", "bad,value"), false));
  }

  @Test
  void mergedTagsMapBothLanguagesAndDoNotModifyVersionManifest() {
    var vocab = new CatalogVocabulary(null);
    var body =
        JSON.createObjectNode()
            .put("action", "mergeTag")
            .put("id", "spreadsheet")
            .put("targetId", "presentation");
    vocab.merge(body, false);
    var persisted = new CatalogVocabulary(vocab.data);
    assertTrue(persisted.matches("excel", false).contains("pptx"));
    var manifest =
        JSON.readTree(
            """
      {"localizedTags":{"en":["spreadsheet","PPT","pptx"],"zh-CN":["电子表格","演示文稿"]}}
      """);
    var original = manifest.deepCopy();
    var result = JSON.createObjectNode().put("kind", "skill");
    persisted.decorate(
        result, JSON.valueToTree(List.of("documentation", "automation")), manifest, true);
    assertEquals(original, manifest);
    assertTrue(result.path("tagAliases").toString().contains("Excel"));
    var old = JSON.createObjectNode().put("kind", "plugin");
    var legacy = JSON.createObjectNode();
    legacy.putArray("tags").add("pptx").add("bad,value");
    persisted.decorate(old, JSON.createArrayNode(), legacy, false);
    assertFalse(old.has("localizedTags"));
    assertFalse(old.has("categories"));
    assertFalse(old.has("tagAliases"));
    assertEquals("documentation", result.path("categories").get(0).path("id").asString());
    assertEquals("automation", result.path("categories").get(1).path("id").asString());
    assertEquals(
        JSON.valueToTree(List.of("presentation")), result.path("localizedTags").path("en"));
    assertEquals(JSON.valueToTree(List.of("演示文稿")), result.path("localizedTags").path("zh-CN"));
    var conflicting =
        (ObjectNode)
            JSON.readTree(
                """
        {"action":"saveTag","zh":"重复","en":"existing","aliases":["ExcEl"]}
        """);
    assertThrows(AurigaException.class, () -> persisted.save(conflicting, false));
  }
}
