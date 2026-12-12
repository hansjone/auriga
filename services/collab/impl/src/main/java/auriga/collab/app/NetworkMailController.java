package auriga.collab.app;

import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.security.*;
import auriga.contracts.iam.v1.*;
import io.grpc.Status;
import io.grpc.StatusRuntimeException;
import java.util.*;
import java.util.concurrent.TimeUnit;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** The bearer identifies the user. Agent labels grant no privilege. */
@RestController
@AuthenticatedOnly
@RequestMapping("/api/collab/v2/network/mail")
@ConditionalOnExpression(
    "${auriga.services.collab.enabled:true} && ('${auriga.service.schema:}' == 'collab' || (${auriga.platform.combined:false} && ${auriga.collab.network.auto-renew.enabled:false}))")
public class NetworkMailController {
  private final NetworkMemberMail mail;
  private final NetworkMailDirectoryServiceGrpc.NetworkMailDirectoryServiceBlockingStub directory;

  public NetworkMailController(
      NetworkMemberMail mail,
      @org.springframework.beans.factory.annotation.Qualifier("collabNetworkIamChannel")
          io.grpc.ManagedChannel channel) {
    this.mail = mail;
    directory = NetworkMailDirectoryServiceGrpc.newBlockingStub(channel);
  }

  private ListNetworkMailMembersResponse authorize(
      String recipient, String query, String after, int limit) {
    var p =
        AuthorizationRules.currentPrincipal()
            .orElseThrow(() -> new AurigaException(CommonErrors.UNAUTHENTICATED));
    if (p.type() != PrincipalType.DEVICE
        || p.context() != TokenContext.DEVICE
        || !TenantContext.require().equals(p.tenantId())
        || TenantContext.PLATFORM_TENANT.equals(p.tenantId())
        || !p.hasPermission("auriga.connect.collab.use")
        || p.deviceId() == null) throw new AurigaException(CommonErrors.FORBIDDEN);
    var request =
        ListNetworkMailMembersRequest.newBuilder()
            .setActorId(p.subject())
            .setDeviceId(p.deviceId())
            .setRecipientId(recipient)
            .setQuery(query)
            .setAfterId(after)
            .setLimit(limit)
            .build();
    try {
      var result = directory.withDeadlineAfter(5, TimeUnit.SECONDS).listNetworkMailMembers(request);
      if (!result.hasActor() || !result.getActor().getMemberId().equals(p.subject()))
        throw new AurigaException(CommonErrors.FORBIDDEN);
      return result;
    } catch (StatusRuntimeException e) {
      var code = e.getStatus().getCode();
      throw new AurigaException(
          code == Status.Code.PERMISSION_DENIED || code == Status.Code.UNAUTHENTICATED
              ? CommonErrors.FORBIDDEN
              : CommonErrors.UNAVAILABLE);
    }
  }

  private UUID owner() {
    return UUID.fromString(authorize("", "", "", 0).getActor().getMemberId());
  }

  @GetMapping("/contacts")
  public ResponseEntity<ObjectNode> contacts(
      @RequestParam(required = false) String query,
      @RequestParam(required = false) String cursor,
      @RequestParam(defaultValue = "20") int limit) {
    require(limit > 0 && limit <= 50);
    if (query != null) validateText(query, 100);
    var page =
        authorize(
            "", query == null ? "" : query, cursor == null ? "" : uuid(cursor).toString(), limit);
    var result = NetworkJson.object();
    var items = result.putArray("items");
    for (var member : page.getItemsList())
      items.add(
          NetworkJson.object()
              .put("memberId", member.getMemberId())
              .put("displayName", member.getDisplayName()));
    if (!page.getNextCursor().isEmpty()) result.put("nextCursor", page.getNextCursor());
    return response(result);
  }

  @GetMapping
  public ResponseEntity<ObjectNode> list(
      @RequestParam String folder,
      @RequestParam(required = false) String cursor,
      @RequestParam(defaultValue = "20") int limit) {
    require(limit > 0 && limit <= 50 && Set.of("inbox", "sent").contains(folder));
    return response(
        mail.list(owner(), folder.equals("inbox"), cursor == null ? null : uuid(cursor), limit));
  }

  @PostMapping(value = "/read", consumes = "application/json")
  public ResponseEntity<ObjectNode> read(@RequestBody byte[] input) {
    var body = parse(input, Set.of("id", "markRead"));
    return response(mail.read(owner(), uuid(text(body, "id", 36)), flag(body, "markRead", true)));
  }

  @PostMapping(consumes = "application/json")
  public ResponseEntity<ObjectNode> send(@RequestBody byte[] input) {
    var body =
        parse(
            input,
            Set.of(
                "requestId", "recipientId", "subject", "text", "replyTo", "viaAgent", "autoReply"));
    var letter =
        new NetworkMemberMail.Letter(
            uuid(text(body, "requestId", 36)),
            uuid(text(body, "recipientId", 36)),
            text(body, "subject", 160),
            text(body, "text", 8000),
            body.has("replyTo") ? uuid(text(body, "replyTo", 36)) : null,
            flag(body, "viaAgent", false),
            flag(body, "autoReply", false));
    require(!letter.subject().contains("\r") && !letter.subject().contains("\n"));
    var page = authorize(letter.recipient().toString(), "", "", 1);
    if (page.getItemsCount() != 1) throw new AurigaException(CommonErrors.FORBIDDEN);
    return response(mail.send(page.getActor(), page.getItems(0), letter));
  }

  private static ResponseEntity<ObjectNode> response(ObjectNode body) {
    return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(body);
  }

  private static JsonNode parse(byte[] input, Set<String> allowed) {
    try {
      var body = NetworkJson.parseMail(input);
      require(body.isObject() && allowed.containsAll(body.propertyNames()));
      return body;
    } catch (AurigaException error) {
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    }
  }

  private static boolean flag(JsonNode obj, String name, boolean fallback) {
    if (!obj.has(name)) return fallback;
    require(obj.path(name).isBoolean());
    return obj.path(name).asBoolean();
  }

  private static String text(JsonNode obj, String name, int max) {
    require(obj.path(name).isString());
    var value = obj.path(name).asString();
    validateText(value, max);
    return value;
  }

  private static void validateText(String value, int max) {
    require(
        value.indexOf(0) < 0
            && value
                .codePoints()
                .anyMatch(c -> !(c >= 9 && c <= 13 || c == 0xfeff || Character.isSpaceChar(c)))
            && value.codePointCount(0, value.length()) <= max);
  }

  private static UUID uuid(String value) {
    try {
      var id = UUID.fromString(value);
      require(id.toString().equalsIgnoreCase(value));
      return id;
    } catch (IllegalArgumentException invalid) {
      throw new AurigaException(CommonErrors.VALIDATION_FAILED);
    }
  }

  private static void require(boolean valid) {
    if (!valid) throw new AurigaException(CommonErrors.VALIDATION_FAILED);
  }
}
