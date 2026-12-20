package auriga.iam;

import auriga.common.context.TenantContext;
import java.time.*;
import java.util.*;
import tools.jackson.databind.node.ObjectNode;

/** Explicit metadata projection: encrypted credentials and private keys never leave IAM. */
public final class CredentialInventory {
  private static final Set<String> TYPES = Set.of("signing", "service", "keyset");
  private final IamStore store;
  private final Clock clock;
  private final auriga.iam.api.CredentialInstallationScope installation;
  private final java.util.function.Supplier<List<auriga.iam.api.CredentialMetadataSource>> sources;

  public CredentialInventory(
      IamStore store,
      Clock clock,
      java.util.function.Supplier<List<auriga.iam.api.CredentialMetadataSource>> sources,
      auriga.iam.api.CredentialInstallationScope installation) {
    this.store = store;
    this.clock = clock;
    this.installation = installation;
    this.sources = sources;
  }

  public ObjectNode list(String type, String status, boolean expiring) {
    IamError.validate(type == null || TYPES.contains(type));
    IamError.validate(
        status == null
            || Set.of("active", "revoked", "expired", "next", "retiring").contains(status));
    List<ObjectNode> items = new ArrayList<>();
    boolean platform = installation != null && installation.permits(TenantContext.require());
    if (platform && (type == null || type.equals("signing")))
      items.addAll(
          store.isolated(
              SigningKeys.PLATFORM,
              () -> store.all("signing_key").stream().map(this::signing).toList()));
    var gaps = new ArrayList<auriga.iam.api.CredentialMetadataSource.Gap>();
    if (items.stream()
        .anyMatch(item -> item.path("type").asString().equals("signing") && !item.has("expiresAt")))
      gaps.add(
          new auriga.iam.api.CredentialMetadataSource.Gap(
              "iam-signing-keys", "validity_unavailable"));
    boolean serviceAvailable = false;
    var availableSources = sources.get();
    for (var source : availableSources) {
      if (!platform && source.name().equals("iam-service-issuance")) {
        gaps.add(
            new auriga.iam.api.CredentialMetadataSource.Gap(source.name(), "installation_scope"));
        continue;
      }
      try {
        var snapshot = source.snapshot();
        gaps.addAll(snapshot.gaps());
        for (var entry : snapshot.entries()) {
          if (entry.type() == null || !TYPES.contains(entry.type())) continue;
          if (!platform
              && (entry.type().equals("service")
                  || entry.type().equals("signing")
                  || Set.of("identity-header", "panel-manifest", "network-root")
                      .contains(entry.source()))) continue;
          if (entry.type().equals("service")) serviceAvailable = true;
          if (type != null && !type.equals(entry.type())) continue;
          String expiry = entry.expiresAt() == null ? "" : entry.expiresAt().toString();
          String state = entry.status();
          if (!state.equals("revoked") && expired(expiry)) state = "expired";
          var view =
              Json.object(
                  "id",
                  entry.id(),
                  "type",
                  entry.type(),
                  "source",
                  entry.source(),
                  "versionLabel",
                  entry.versionLabel(),
                  "status",
                  state,
                  "expiringSoon",
                  soon(expiry) && !state.equals("revoked"));
          if (entry.issuedAt() != null) view.put("issuedAt", entry.issuedAt().toString());
          if (!expiry.isEmpty()) view.put("expiresAt", expiry);
          items.add(view);
        }
      } catch (RuntimeException unavailable) {
        gaps.add(new auriga.iam.api.CredentialMetadataSource.Gap(source.name(), "unavailable"));
      }
    }
    if (availableSources.isEmpty())
      gaps.add(
          new auriga.iam.api.CredentialMetadataSource.Gap("platform-keysets", "not_configured"));
    if (!platform && (type == null || type.equals("signing")))
      gaps.add(
          new auriga.iam.api.CredentialMetadataSource.Gap(
              "iam-signing-keys", "installation_scope"));
    var filtered =
        items.stream()
            .filter(r -> status == null || status.equals(r.path("status").asString()))
            .filter(r -> !expiring || r.path("expiringSoon").asBoolean())
            .sorted(Comparator.comparing(r -> r.path("id").asString()))
            .toList();
    return Json.object(
        "items", filtered, "serviceMetadataAvailable", serviceAvailable, "sourceGaps", gaps);
  }

  private ObjectNode signing(ObjectNode row) {
    String expiry = row.path("retainUntil").asString("");
    String state = row.path("state").asString();
    var view =
        Json.object(
            "id",
            row.path("kid").asString(),
            "type",
            "signing",
            "status",
            expired(expiry) ? "expired" : state.equals("current") ? "active" : state,
            "expiringSoon",
            soon(expiry));
    if (row.has("publishedAt")) view.put("issuedAt", row.path("publishedAt").asString());
    if (!expiry.isEmpty()) view.put("expiresAt", expiry);
    return view;
  }

  private boolean expired(String expiry) {
    return !expiry.isEmpty() && !Instant.parse(expiry).isAfter(clock.instant());
  }

  private boolean soon(String expiry) {
    return !expiry.isEmpty()
        && !expired(expiry)
        && !Instant.parse(expiry).isAfter(clock.instant().plus(Duration.ofDays(7)));
  }
}
