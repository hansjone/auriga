package auriga.resource.app;

import static auriga.resource.persistence.ResourceWorkflowStore.json;
import static auriga.resource.persistence.ResourceWorkflowStore.number;
import static auriga.resource.web.ResourceBody.*;

import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.events.EventPublisher;
import auriga.common.persistence.UuidV7;
import auriga.common.security.AurigaPrincipal;
import auriga.resource.objectstore.ObjectStore;
import auriga.resource.persistence.*;
import com.networknt.schema.*;
import java.io.InputStream;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import java.util.function.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Member catalog selections, authenticated downloads and installation reports. */
public final class CatalogDelivery {
  private final ResourceStore tx;
  private final CatalogAssignments assignments;
  private final DesktopAssignments desktop;

  public DesktopAssignments desktop() {
    return desktop;
  }

  CatalogAssignments.Effective legacyAssignment(ResourceAccess.Reader r, UUID p) {
    return assignments.effective(r).get(p);
  }

  private final ResourceWorkflowStore db;
  private final ResourceAccess access;
  private final CatalogWorkflow catalog;
  private final ResourceMemberDelivery delivery;
  private final Clock clock;
  private final ResourceCursor cursors;
  private final Supplier<ObjectStore> objects;
  private final SchemaRegistry schemas =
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

  public CatalogDelivery(
      ResourceStore tx,
      ResourceWorkflowStore db,
      ResourceAccess access,
      CatalogWorkflow catalog,
      ResourceMemberDelivery delivery,
      EventPublisher events,
      Clock clock,
      ResourceCursor cursors,
      Supplier<ObjectStore> objects) {
    this.tx = tx;
    this.db = db;
    this.access = access;
    this.catalog = catalog;
    this.delivery = delivery;
    this.clock = clock;
    this.cursors = cursors;
    this.objects = objects;
    this.assignments = new CatalogAssignments(db, access, catalog, events, clock);
    this.desktop = new DesktopAssignments(tx, db, access, catalog, cursors, clock, this);
  }

  void validate(String type, JsonNode n) {
    if (!schemas
        .getSchema(
            SchemaLocation.of(
                "classpath:auriga/contracts/resource/unified.schema.json#/$defs/" + type))
        .validate(n)
        .isEmpty()) throw invalid();
  }

  private static AurigaException conflict() {
    return new AurigaException(CommonErrors.CONFLICT);
  }

  private static AurigaException missing() {
    return new AurigaException(CommonErrors.NOT_FOUND);
  }

  private static void match(String etag, long rev) {
    ResourceOperations.match(etag, rev);
  }

  private UUID client(AurigaPrincipal actor, ObjectNode body) {
    var c = uuid(body, "clientId");
    var r = access.catalogMember(actor);
    // Bind all operations, including historical installations and tickets without snapshots.
    if (r.desktop()) {
      if (!actor.deviceId().equals(c.toString())) throw missing();
      access.requireDesktop(actor, c);
    } else if (!access.trustedCloud(actor, c)) throw missing();
    return c;
  }

  private Map<String, Object> installation(ResourceAccess.Reader r, UUID c, UUID p) {
    return db.row(
        "SELECT * FROM resource.catalog_installation WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:c AND package_id=:p FOR UPDATE",
        db.args("owner", r.account(), "c", c, "p", p));
  }

  private void lock(ResourceAccess.Reader r, UUID c, UUID p) {
    db.lock("catalog-install/" + r.account() + "/" + c + "/" + p);
  }

  ObjectNode identity(ResourceAccess.Reader r, Map<String, Object> v) {
    return JSON.createObjectNode()
        .put("tenantId", r.tenant().toString())
        .put("packageId", v.get("package_id").toString())
        .put("versionId", v.get("id").toString())
        .put("kind", json(v, "manifest").path("kind").asString())
        .put("version", v.get("version").toString())
        .put("manifestDigest", v.get("digest").toString());
  }

  private Map<String, Object> admit(ResourceAccess.Reader r, JsonNode identity, boolean active) {
    return admit(r, identity, active, false);
  }

  private Map<String, Object> admit(
      ResourceAccess.Reader r, JsonNode identity, boolean active, boolean allowDeprecated) {
    if (!identity.path("tenantId").asString().equals(r.tenant().toString())) throw missing();
    UUID p = uuid(identity, "packageId"), v = uuid(identity, "versionId");
    var pack = catalog.pkg(r, p, false);
    var row = catalog.ver(r, p, v, false);
    if (!identity(r, row).equals(identity)) throw missing();
    if (active && catalog.revoked(row)) throw missing();
    if (active && r.desktop()) catalog.installAccess().checkVersion(r, p, v);
    if (active) {
      String state = row.get("state").toString();
      boolean publishedAndEnabled =
          state.equals("published") && Boolean.TRUE.equals(pack.get("enabled"));
      boolean existingDeprecated =
          allowDeprecated && state.equals("deprecated") && row.get("release_sequence") != null;
      if (!publishedAndEnabled && !existingDeprecated) throw missing();
    }
    return row;
  }

  private void fresh(ResourceAccess.Reader reader, Map<String, Object> version) {
    var pack = catalog.pkg(reader, (UUID) version.get("package_id"), false);
    if (number(version, "release_sequence") != number(pack, "release_high_water")) throw conflict();
  }

  private static boolean enableInstalled(JsonNode resource, JsonNode selection) {
    return resource != null
        && selection.path("action").asString().equals("enable")
        && resource.path("identity").equals(selection.path("identity"))
        && !CatalogStatePolicy.desired(resource).equals("REMOVED");
  }

  private ObjectNode ref(ResourceAccess.Reader r, Map<String, Object> v) {
    if (v.get("release_sequence") == null
        || !Set.of("published", "deprecated").contains(v.get("state"))
        || catalog.revoked(v)) throw missing();
    long sequence = number(v, "release_sequence");
    var env = catalog.envelope(r, v, sequence);
    var rev = delivery.revocations();
    String end = env.path("notAfter").asString(), re = rev.path("expiresAt").asString();
    String expiry = Instant.parse(end).isBefore(Instant.parse(re)) ? end : re;
    var n = JSON.createObjectNode();
    n.set("identity", identity(r, v));
    n.set("envelope", env);
    n.put(
            "manifestDownloadPath",
            CatalogWorkflow.base((UUID) v.get("package_id"), (UUID) v.get("id")) + "/manifest")
        .put("releaseSequence", sequence)
        .put("enabled", true)
        .put("installationMode", "optional");
    n.set(
        "lease",
        JSON.createObjectNode()
            .put("envelopeNotAfter", end)
            .put("revocationsExpiresAt", re)
            .put("expiresAt", expiry)
            .put("revocationRevision", rev.path("revision").asLong()));
    var a = n.putArray("artifacts");
    for (var item : json(v, "manifest").path("artifacts"))
      a.add(
          JSON.createObjectNode()
              .put("artifactId", item.path("id").asString())
              .put("digest", item.path("digest").asString())
              .put("sizeBytes", item.path("sizeBytes").asLong())
              .put(
                  "downloadPath",
                  CatalogWorkflow.base((UUID) v.get("package_id"), (UUID) v.get("id"))
                      + "/artifacts/"
                      + item.path("id").asString()));
    return n;
  }

  private void saveInstallation(Map<String, Object> row, ObjectNode document, long revision) {
    db.update(
        """
        UPDATE resource.catalog_installation SET document=CAST(:doc AS jsonb),revision=:rev,version_id=:v,
          desktop_snapshot=CASE WHEN revision=:rev THEN desktop_snapshot END,
          collected_generation=NULL,market_installed=COALESCE(market_installed,
            CASE document->'report'->>'state' WHEN 'applied' THEN true
              WHEN 'disabled' THEN true WHEN 'removed' THEN false END)
        WHERE tenant_id=:tenant AND id=:id
        """,
        db.args(
            "id",
            row.get("id"),
            "doc",
            document.toString(),
            "rev",
            revision,
            "v",
            uuid(document.path("resource").path("identity"), "versionId")));
  }

  /** Only a revoked installed release falling back to an effective mandatory rule is automatic. */
  private void authorizeRevocationFallback(
      ResourceAccess.Reader reader,
      UUID client,
      JsonNode previous,
      ObjectNode resource,
      CatalogAssignments.Effective policy) {
    if (previous == null) return;
    long high =
        Math.max(
            previous.path("releaseSequence").asLong(),
            previous.path("downgradeAuthorization").path("fromReleaseSequence").asLong());
    if (resource.path("releaseSequence").asLong() >= high) return;
    boolean continuing =
        previous.path("identity").equals(resource.path("identity"))
            && previous
                .path("downgradeAuthorization")
                .path("reason")
                .asString()
                .equals("revocation");
    if (!continuing
        && (policy == null
            || policy.mode().equals("optional")
            || !policy.identity().equals(resource.path("identity")))) throw conflict();
    var old =
        continuing
            ? db.row(
                "SELECT * FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:pkg AND release_sequence=:sequence",
                db.args("pkg", uuid(resource.path("identity"), "packageId"), "sequence", high))
            : admit(reader, previous.path("identity"), false);
    if (!catalog.revoked(old)) throw conflict();
    var issuedAt = ResourceSigning.issuedAt(clock.instant());
    var authorization =
        JSON.createObjectNode()
            .put("schemaVersion", 2)
            .put("purpose", "downgrade")
            .put("authorizationId", UuidV7.next().toString())
            .put("ownerId", reader.account().toString())
            .put("instanceId", client.toString())
            .put("fromReleaseSequence", high)
            .put("toReleaseSequence", resource.path("releaseSequence").asLong())
            .put("issuedAt", ResourceSigning.time(issuedAt))
            .put("expiresAt", ResourceSigning.time(issuedAt.plusSeconds(600)))
            .put("reason", "revocation");
    authorization.set("identity", resource.path("identity"));
    resource.set("downgradeAuthorization", catalog.signDowngrade(authorization));
  }

  private void refreshDowngrade(ObjectNode resource) {
    if (!resource.has("downgradeAuthorization")) return;
    var authorization = (ObjectNode) resource.path("downgradeAuthorization").deepCopy();
    var now = clock.instant();
    if (Instant.parse(authorization.path("expiresAt").asString()).isAfter(now.plusSeconds(30)))
      return;
    var previousIssuedAt = Instant.parse(authorization.path("issuedAt").asString());
    var issuedAt = ResourceSigning.issuedAt(now);
    if (issuedAt.isBefore(previousIssuedAt)) issuedAt = previousIssuedAt;
    authorization.put("issuedAt", ResourceSigning.time(issuedAt));
    authorization.put("expiresAt", ResourceSigning.time(issuedAt.plusSeconds(600)));
    // Renew the same one-use grant, never mint a fresh ID on a retry.
    resource.set("downgradeAuthorization", catalog.signDowngrade(authorization));
  }

  public JsonNode select(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    validate("UnifiedInstallationInput", body);
    UUID c = client(actor, body);
    var selection = body.path("selection");
    var id = selection.path("identity");
    UUID p = uuid(id, "packageId");
    String action = selection.path("action").asString();
    boolean planned = body.has("desktopPlanId");
    boolean personalAction =
        Set.of("disable", "remove").contains(action)
            && id.path("kind").asString().equals("plugin")
            && access.isDesktop(actor);
    if (planned
        && (!Set.of("install", "enable").contains(action)
            || !id.path("kind").asString().equals("plugin"))) throw invalid();
    return catalog.mutate(
        actor,
        ResourceAccess.READ,
        false,
        "installation/" + c + "/" + p,
        key,
        etag,
        body,
        r -> {
          db.lock("catalog-assignments");
          var version = admit(r, id, Set.of("install", "enable").contains(action));
          if (planned) desktop.selected(actor, r, c, p, body);
          if (!personalAction)
            CatalogAssignments.check(
                assignments.effective(r).get(p), id, number(version, "release_sequence"), action);
        },
        r -> {
          lock(r, c, p);
          var v = admit(r, id, Set.of("install", "enable").contains(action));
          var policy = assignments.effective(r).get(p);
          // The installed high water is checked after the current installation is locked.
          var rows =
              db.rows(
                  "SELECT * FROM resource.catalog_installation WHERE tenant_id=:tenant AND owner_id=:o AND client_id=:c AND package_id=:p FOR UPDATE",
                  db.args("o", r.account(), "c", c, "p", p));
          long rev = rows.isEmpty() ? 0 : number(rows.getFirst(), "revision");
          match(etag, rev);
          if (rev == 0 && !action.equals("install")) throw missing();
          var old = rows.isEmpty() ? null : json(rows.getFirst(), "document");
          policy =
              CatalogAssignments.atLeast(
                  policy,
                  old == null ? null : old.path("resource"),
                  identity -> available(r, identity));
          if (!personalAction)
            CatalogAssignments.check(policy, id, number(v, "release_sequence"), action);
          var snapshot = planned ? desktop.selected(actor, r, c, p, body) : null;
          if (Set.of("install", "enable").contains(action)
              && (policy == null || policy.mode().equals("optional"))
              && !planned
              && !enableInstalled(old == null ? null : old.path("resource"), selection))
            fresh(r, v);
          if (old != null
              && Set.of("install", "enable").contains(action)
              && !CatalogStatePolicy.desired(old.path("resource")).equals("REMOVED")
              && available(r, old.path("resource").path("identity"))
              && number(v, "release_sequence")
                  < old.path("resource").path("releaseSequence").asLong()) throw conflict();
          if (old != null
              && Set.of("disable", "remove").contains(action)
              && !old.path("resource").path("identity").equals(id)) throw conflict();
          var resource =
              Set.of("disable", "remove").contains(action)
                  ? old.path("resource").deepCopy()
                  : ref(r, v);
          ((ObjectNode) resource)
              .put(
                  "installationMode",
                  planned
                      ? snapshot.path("mode").asString()
                      : policy == null ? "optional" : policy.mode());
          if (Set.of("install", "enable").contains(action))
            authorizeRevocationFallback(
                r, c, old == null ? null : old.path("resource"), (ObjectNode) resource, policy);
          CatalogStatePolicy.dispatch(
              (ObjectNode) resource,
              CatalogStatePolicy.advance(rev, rev),
              CatalogStatePolicy.stateForAction(action));
          var n =
              JSON.createObjectNode()
                  .put("clientId", c.toString())
                  .put("installationRevision", rev + 1)
                  .put(
                      "selectionRevision",
                      old == null ? 1 : old.path("selectionRevision").asLong() + 1)
                  .put("generation", old == null ? 1 : old.path("generation").asLong() + 1)
                  .put("state", "applying")
                  .put("reportSource", "member");
          n.set("resource", resource);
          if (rows.isEmpty())
            db.update(
                "INSERT INTO resource.catalog_installation(id,tenant_id,owner_id,client_id,package_id,version_id,revision,document) VALUES(:id,:tenant,:o,:c,:p,:v,:rev,CAST(:doc AS jsonb))",
                db.args(
                    "id",
                    UuidV7.next(),
                    "o",
                    r.account(),
                    "c",
                    c,
                    "p",
                    p,
                    "v",
                    v.get("id"),
                    "rev",
                    rev + 1,
                    "doc",
                    n.toString()));
          else saveInstallation(rows.getFirst(), n, rev + 1);
          if (planned)
            db.update(
                "UPDATE resource.catalog_installation SET desktop_snapshot=CAST(:snapshot AS jsonb) WHERE tenant_id=:tenant AND owner_id=:o AND client_id=:c AND package_id=:p",
                db.args("o", r.account(), "c", c, "p", p, "snapshot", snapshot.toString()));
          return n;
        });
  }

  // A revoked desktop may still report the state of its own existing installation. This query
  // cannot mint a ticket, expose another version or re-enable a selection.
  private Map<String, Object> observation(ResourceAccess.Reader r, UUID c, JsonNode id) {
    var version =
        db.row(
            """
            SELECT v.* FROM resource.catalog_package p
            JOIN resource.catalog_version v ON v.tenant_id=p.tenant_id AND v.package_id=p.id
            JOIN resource.catalog_installation i ON i.tenant_id=p.tenant_id AND i.package_id=p.id
              AND i.version_id=v.id
            WHERE p.tenant_id=:tenant AND p.id=:p AND v.id=:v AND i.owner_id=:o AND i.client_id=:c
            FOR UPDATE OF p,v
            """,
            db.args(
                "p", uuid(id, "packageId"), "v", uuid(id, "versionId"), "o", r.account(), "c", c));
    if (!identity(r, version).equals(id)) throw missing();
    return version;
  }

  private ObjectNode bound(
      AurigaPrincipal actor,
      ResourceAccess.Reader r,
      UUID c,
      JsonNode body,
      String etag,
      boolean active) {
    var id = body.path("identity");
    // Match the package-before-installation lock order used by selection updates.
    var version = !active && r.desktop() ? observation(r, c, id) : admit(r, id, active);
    // Preserve removal acknowledgements without allowing a retired plug-in to be reactivated.
    if (version.get("cleanup_state") != null && !"removed".equals(body.path("state").asString("")))
      throw missing();
    var row = installation(r, c, uuid(id, "packageId"));
    if (active) desktop.verifyBound(actor, r, c, row);
    match(etag, number(row, "revision"));
    var doc = (ObjectNode) json(row, "document");
    if (!doc.path("resource").path("identity").equals(id)
        || number(row, "revision") != counter(body, "installationRevision"))
      throw CatalogStatePolicy.conflict();
    if (active
        && (!CatalogStatePolicy.desired(doc.path("resource")).equals("ENABLED")
            || !Set.of("applying", "applied", "pending_restart", "overridden", "failed")
                .contains(doc.path("state").asString()))) throw missing();
    return doc;
  }

  public JsonNode ticket(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    validate("UnifiedDownloadTicketInput", body);
    UUID c = client(actor, body);
    return catalog.mutate(
        actor,
        ResourceAccess.READ,
        false,
        "ticket/" + c,
        key,
        etag,
        body,
        r -> bound(actor, r, c, body, etag, true),
        r -> {
          var doc = bound(actor, r, c, body, etag, true);
          return mintTicket(r, c, doc);
        },
        false);
  }

  private JsonNode mintTicket(ResourceAccess.Reader r, UUID c, JsonNode doc) {
    var resource =
        CatalogStatePolicy.dispatch(
            (ObjectNode) doc.path("resource").deepCopy(),
            doc.path("installationRevision").asLong(),
            CatalogStatePolicy.desired(doc.path("resource")));
    Instant lease = Instant.parse(resource.path("lease").path("expiresAt").asString());
    if (!clock.instant().isBefore(lease)) throw missing();
    refreshDowngrade(resource);
    byte[] random = new byte[32];
    new java.security.SecureRandom().nextBytes(random);
    String ticket = Base64.getUrlEncoder().withoutPadding().encodeToString(random);
    Instant expiry = clock.instant().plusSeconds(60);
    if (expiry.isAfter(lease)) expiry = lease;
    var id = resource.path("identity");
    db.update(
        "INSERT INTO resource.catalog_ticket(id,tenant_id,owner_id,client_id,package_id,version_id,installation_revision,ticket_hash,expires_at) VALUES(:id,:tenant,:o,:c,:p,:v,:rev,:hash,:expiry)",
        db.args(
            "id",
            UuidV7.next(),
            "o",
            r.account(),
            "c",
            c,
            "p",
            uuid(id, "packageId"),
            "v",
            uuid(id, "versionId"),
            "rev",
            doc.path("installationRevision").asLong(),
            "hash",
            ResourceOperations.hash(ticket),
            "expiry",
            Timestamp.from(expiry)));
    var n =
        JSON.createObjectNode()
            .put("ticket", ticket)
            .put("clientId", c.toString())
            .put("expiresAt", ResourceSigning.time(expiry));
    n.set("resource", resource);
    n.set("revocations", delivery.revocations());
    return n;
  }

  public InputStream download(
      AurigaPrincipal actor, ObjectNode body, String key, String etag, boolean range) {
    validate("UnifiedDownloadInput", body);
    UUID c = client(actor, body);
    if (range || key == null || etag == null || !key.matches("[\\x21-\\x7E]{1,128}"))
      throw invalid();
    var r = access.catalogMember(actor);
    return tx.write(
        () -> {
          var ticket =
              db.row(
                  "SELECT * FROM resource.catalog_ticket WHERE tenant_id=:tenant AND owner_id=:o AND client_id=:c AND ticket_hash=:hash",
                  db.args(
                      "o",
                      r.account(),
                      "c",
                      c,
                      "hash",
                      ResourceOperations.hash(body.path("ticket").asString())));
          if (!((Timestamp) ticket.get("expires_at")).toInstant().isAfter(clock.instant()))
            throw missing();
          catalog.pkg(r, (UUID) ticket.get("package_id"), false);
          var row = installation(r, c, (UUID) ticket.get("package_id"));
          match(etag, number(row, "revision"));
          if (number(row, "revision") != number(ticket, "installation_revision")
              || !row.get("version_id").equals(ticket.get("version_id"))) throw missing();
          var id = json(row, "document").path("resource").path("identity");
          admit(r, id, true);
          desktop.verifyBound(actor, r, c, row);
          if (!CatalogStatePolicy.desired(json(row, "document").path("resource")).equals("ENABLED"))
            throw missing();
          if (db.update(
                  "UPDATE resource.catalog_ticket SET consumed_at=:now WHERE tenant_id=:tenant AND id=:id AND consumed_at IS NULL AND expires_at>:now",
                  db.args("id", ticket.get("id"), "now", Timestamp.from(clock.instant())))
              != 1) throw conflict();
          db.update(
              """
              UPDATE resource.catalog_market_total SET download_count=download_count+1
              WHERE tenant_id=:tenant AND package_id=:p
              """,
              db.args("p", ticket.get("package_id")));
          return catalog.download(
              actor,
              (UUID) ticket.get("package_id"),
              (UUID) ticket.get("version_id"),
              text(body, "artifactId", 64),
              false);
        });
  }

  public JsonNode renew(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    validate("UnifiedRenewalInput", body);
    UUID c = client(actor, body);
    return catalog.mutate(
        actor,
        ResourceAccess.READ,
        false,
        "renew/" + c,
        key,
        etag,
        body,
        r -> bound(actor, r, c, body, etag, true),
        r -> {
          var doc = bound(actor, r, c, body, etag, true);
          if (counter(body, "selectionRevision") != doc.path("selectionRevision").asLong()
              || counter(body, "releaseSequence")
                  != doc.path("resource").path("releaseSequence").asLong()) throw conflict();
          var v = admit(r, body.path("identity"), true, true);
          var updated = ref(r, v);
          if (doc.path("resource").has("downgradeAuthorization"))
            updated.set(
                "downgradeAuthorization", doc.path("resource").path("downgradeAuthorization"));
          updated.put("installationMode", CatalogAssignments.mode(doc.path("resource")));
          if (updated.path("releaseSequence").asLong() != counter(body, "releaseSequence"))
            throw conflict();
          CatalogStatePolicy.dispatch(
              updated,
              doc.path("resource").path("installationRevision").asLong(),
              CatalogStatePolicy.desired(doc.path("resource")));
          doc.set("resource", updated);
          saveInstallation(
              installation(r, c, uuid(body.path("identity"), "packageId")),
              doc,
              counter(body, "installationRevision"));
          return mintTicket(r, c, doc);
        },
        false);
  }

  public JsonNode report(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    validate("UnifiedMemberInstallationReport", body);
    UUID c = client(actor, body);
    return catalog.mutate(
        actor,
        ResourceAccess.READ,
        false,
        "report/" + c,
        key,
        etag,
        body,
        r -> bound(actor, r, c, body, etag, false),
        r -> {
          var doc = bound(actor, r, c, body, etag, false);
          // Member plugin reports describe native DSH installations.
          // Old plugin removal tombstones must not permanently reject a later native reinstall.
          boolean pluginObservation =
              "plugin".equals(doc.path("resource").path("identity").path("kind").asString());
          if (!pluginObservation
              && installation(r, c, uuid(body.path("identity"), "packageId"))
                      .get("collected_generation")
                  != null) throw CatalogStatePolicy.conflict();
          if (!CatalogStatePolicy.tuple(
              doc.path("resource"),
              doc.path("selectionRevision").asLong(),
              doc.path("generation").asLong(),
              body,
              "member")) throw CatalogStatePolicy.conflict();
          String state = body.path("state").asString();
          boolean observed = Set.of("applied", "disabled", "removed").contains(state);
          if (observed
              && (pluginObservation
                  ? doc.path("generation").asLong() != body.path("observedGeneration").asLong()
                  : !CatalogStatePolicy.acknowledged(
                      doc.path("resource"),
                      doc.path("selectionRevision").asLong(),
                      doc.path("generation").asLong(),
                      body,
                      "member"))) throw CatalogStatePolicy.conflict();
          var report = body.deepCopy();
          report.put("reportSource", "member");
          doc.set("report", report);
          doc.put("state", state);
          if (observed)
            db.update(
                "UPDATE resource.catalog_installation SET market_installed=:installed"
                    + " WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:client AND package_id=:pkg",
                db.args(
                    "installed",
                    !state.equals("removed"),
                    "owner",
                    r.account(),
                    "client",
                    c,
                    "pkg",
                    uuid(body.path("identity"), "packageId")));
          saveInstallation(
              installation(r, c, uuid(body.path("identity"), "packageId")),
              doc,
              counter(body, "installationRevision"));
          // Preparation errors and pending restarts describe the target, not what DSH
          // actually has installed. Only confirmed native reports advance this snapshot.
          if (pluginObservation && observed && r.desktop())
            db.update(
                "UPDATE resource.catalog_installation SET desktop_reported_at=:now, desktop_observation=CAST(:observation AS jsonb) WHERE tenant_id=:tenant AND owner_id=:o AND client_id=:c AND package_id=:p",
                db.args(
                    "observation",
                    report.toString(),
                    "now",
                    Timestamp.from(clock.instant()),
                    "o",
                    r.account(),
                    "c",
                    c,
                    "p",
                    uuid(body.path("identity"), "packageId")));
          if (state.equals("removed") && !pluginObservation) {
            var next = doc.deepCopy().put("generation", doc.path("generation").asLong() + 1);
            db.update(
                "UPDATE resource.catalog_installation SET document=CAST(:doc AS jsonb),collected_generation=:generation WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:client AND package_id=:pkg AND revision=:revision",
                db.args(
                    "doc",
                    next.toString(),
                    "generation",
                    next.path("generation").asLong(),
                    "owner",
                    r.account(),
                    "client",
                    c,
                    "pkg",
                    uuid(body.path("identity"), "packageId"),
                    "revision",
                    counter(body, "installationRevision")));
          }
          return doc;
        });
  }

  public JsonNode installations(
      AurigaPrincipal actor, UUID c, String kind, int limit, String cursor) {
    var b = JSON.createObjectNode().put("clientId", c.toString());
    client(actor, b);
    var r = access.catalogMember(actor);
    reconcileMember(r, c);
    var result =
        (ObjectNode)
            page(
                r,
                "installations/" + c + "/" + kind,
                limit,
                cursor,
                " AND owner_id=:owner AND client_id=:client",
                db.args("owner", r.account(), "client", c),
                kind);
    return tx.read(() -> installationFailures(result, r, c, kind, "member"));
  }

  private ObjectNode installationFailures(
      ObjectNode result, ResourceAccess.Reader r, UUID target, String kind, String scope) {
    result.put("allowPersonalPlugins", r.personalPlugins());
    var failures = result.putArray("assignmentFailures");
    db.rows(
            "SELECT f.package_id,f.error_code FROM resource.catalog_assignment_failure f JOIN resource.catalog_package p ON p.tenant_id=f.tenant_id AND p.id=f.package_id WHERE f.tenant_id=:tenant AND f.owner_id=:owner AND f.target_id=:target AND f.scope=:scope"
                + catalog.visible(r)
                + (kind == null ? "" : " AND p.kind=:kind")
                + " ORDER BY f.package_id LIMIT 200",
            catalog.args(r, "owner", r.account(), "target", target, "kind", kind, "scope", scope))
        .forEach(
            failure ->
                failures.add(
                    JSON.createObjectNode()
                        .put("packageId", failure.get("package_id").toString())
                        .put("state", "failed")
                        .put("errorCode", failure.get("error_code").toString())));
    return result;
  }

  public JsonNode createAssignment(
      AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    validate("UnifiedAssignmentInput", body);
    return catalog.mutate(
        actor,
        "resource.distributions.manage",
        true,
        "assignment-create",
        key,
        etag,
        body,
        r -> {},
        r -> {
          match(etag, 0);
          return assignments.create(r, body);
        });
  }

  public JsonNode removeAssignment(AurigaPrincipal actor, UUID id, String key, String etag) {
    return catalog.mutate(
        actor,
        "resource.distributions.manage",
        true,
        "assignment-remove/" + id,
        key,
        etag,
        JSON.createObjectNode().put("id", id.toString()),
        r -> assignments.row(id),
        r -> assignments.remove(r, id, etag));
  }

  public JsonNode assignments(AurigaPrincipal actor, int limit, String cursor) {
    return assignments(actor, limit, cursor, null, null, null);
  }

  public JsonNode assignments(
      AurigaPrincipal actor, int limit, String cursor, String kind, String scope, String mode) {
    if (limit < 1
        || limit > 200
        || kind != null && !Set.of("plugin", "skill", "tool").contains(kind)
        || scope != null && !Set.of("tenant", "member", "group").contains(scope)
        || mode != null && !Set.of("required", "default", "optional").contains(mode))
      throw invalid();
    var reader = access.administrator(actor, "resource.distributions.manage");
    String key = "catalog/assignments";
    String cursorScope =
        kind == null && scope == null && mode == null
            ? key
            : key + "/" + kind + "/" + scope + "/" + mode;
    return tx.write(
        () -> {
          String authorized =
              " FROM resource.catalog_assignment a JOIN resource.catalog_package p ON p.tenant_id=a.tenant_id AND p.id=a.package_id WHERE a.tenant_id=:tenant"
                  + catalog.visible(reader)
                  + (kind == null ? "" : " AND p.kind=:kind")
                  + (scope == null ? "" : " AND a.scope=:scope")
                  + (mode == null ? "" : " AND a.installation_mode=:mode");
          var args = catalog.args(reader, "kind", kind, "scope", scope, "mode", mode);
          var position = cursors.decode(cursor, reader, cursorScope, limit);
          if (position == null) {
            var top = db.rows("SELECT a.id" + authorized + " ORDER BY a.id DESC LIMIT 1", args);
            position =
                cursors.initial(top.isEmpty() ? new UUID(0, 0) : (UUID) top.getFirst().get("id"));
          }
          args.put("after", position.after());
          args.put("ceiling", position.ceiling());
          args.put("limit", limit + 1);
          var rows =
              db.rows(
                  "SELECT a.*"
                      + authorized
                      + " AND a.id>:after AND a.id<=:ceiling ORDER BY a.id LIMIT :limit",
                  args);
          var result = JSON.createObjectNode();
          result.put(
              "total",
              number(
                  db.row("SELECT COUNT(*) AS total" + authorized + " AND a.id<=:ceiling", args),
                  "total"));
          var items = result.putArray("items");
          for (var row : rows.subList(0, Math.min(limit, rows.size())))
            items.add(assignments.view(reader, row));
          if (rows.size() > limit)
            result.put(
                "nextCursor",
                cursors.encode(
                    reader,
                    cursorScope,
                    limit,
                    new ResourceCursor.Position(
                        (UUID) rows.get(limit - 1).get("id"),
                        position.ceiling(),
                        position.expires())));
          return result;
        });
  }

  public JsonNode assignment(AurigaPrincipal actor, UUID id) {
    var reader = access.administrator(actor, "resource.distributions.manage");
    return tx.read(() -> assignments.view(reader, assignments.row(id, false), false));
  }

  private Map<String, Object> failureArgs(
      ResourceAccess.Reader reader, UUID target, UUID pkg, String scope) {
    return db.args("owner", reader.account(), "target", target, "pkg", pkg, "scope", scope);
  }

  private void assignmentFailed(
      ResourceAccess.Reader reader, UUID target, UUID pkg, String scope, RuntimeException failure) {
    var args = failureArgs(reader, target, pkg, scope);
    args.put(
        "error",
        failure instanceof AurigaException a
            ? a.errorCode().code()
            : CommonErrors.UNAVAILABLE.code());
    args.put("now", Timestamp.from(clock.instant()));
    if (!db.rows(
            "SELECT package_id FROM resource.catalog_assignment_failure WHERE tenant_id=:tenant AND owner_id=:owner AND target_id=:target AND package_id=:pkg AND scope=:scope AND error_code=:error",
            args)
        .isEmpty()) return;
    db.update(
        "INSERT INTO resource.catalog_assignment_failure(tenant_id,owner_id,target_id,package_id,scope,error_code,updated_at) VALUES(:tenant,:owner,:target,:pkg,:scope,:error,:now) ON CONFLICT(tenant_id,owner_id,target_id,package_id,scope) DO UPDATE SET error_code=EXCLUDED.error_code,updated_at=EXCLUDED.updated_at WHERE catalog_assignment_failure.error_code IS DISTINCT FROM EXCLUDED.error_code",
        args);
  }

  private boolean hasAssignmentFailure(
      ResourceAccess.Reader reader, UUID target, UUID pkg, String scope) {
    return !db.rows(
            "SELECT package_id FROM resource.catalog_assignment_failure WHERE tenant_id=:tenant AND owner_id=:owner AND target_id=:target AND package_id=:pkg AND scope=:scope",
            failureArgs(reader, target, pkg, scope))
        .isEmpty();
  }

  private void assignmentRecovered(
      ResourceAccess.Reader reader, UUID target, UUID pkg, String scope) {
    db.update(
        "DELETE FROM resource.catalog_assignment_failure WHERE tenant_id=:tenant AND owner_id=:owner AND target_id=:target AND package_id=:pkg AND scope=:scope",
        failureArgs(reader, target, pkg, scope));
  }

  private boolean available(ResourceAccess.Reader reader, JsonNode identity) {
    var rows =
        db.rows(
            "SELECT v.* FROM resource.catalog_version v JOIN resource.catalog_package p ON p.tenant_id=v.tenant_id AND p.id=v.package_id WHERE v.tenant_id=:tenant AND v.id=:v AND p.id=:p AND ((v.state='published' AND p.enabled) OR (v.state='deprecated' AND v.release_sequence IS NOT NULL))"
                + catalog.visible(reader),
            catalog.args(
                reader, "p", uuid(identity, "packageId"), "v", uuid(identity, "versionId")));
    return !rows.isEmpty()
        && (!reader.desktop()
            || catalog
                .installAccess()
                .allowsVersion(reader, uuid(identity, "packageId"), uuid(identity, "versionId")))
        && identity(reader, rows.getFirst()).equals(identity)
        && !catalog.revoked(rows.getFirst());
  }

  private void reconcileMember(ResourceAccess.Reader reader, UUID client) {
    var packages =
        tx.read(
            () -> {
              var ids = new TreeSet<UUID>();
              db.rows(
                      "SELECT package_id FROM resource.catalog_installation WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:client",
                      db.args("owner", reader.account(), "client", client))
                  .forEach(row -> ids.add((UUID) row.get("package_id")));
              ids.addAll(assignments.effective(reader).keySet());
              db.rows(
                      "SELECT package_id FROM resource.catalog_assignment_failure WHERE tenant_id=:tenant AND owner_id=:owner AND target_id=:target AND scope='member'",
                      db.args("owner", reader.account(), "target", client))
                  .forEach(row -> ids.add((UUID) row.get("package_id")));
              return ids;
            });
    for (UUID pkg : packages) {
      try {
        if (tx.read(() -> reconcileMemberPackage(reader, client, pkg, false)))
          tx.writeIndependent(() -> reconcileMemberPackage(reader, client, pkg, true));
      } catch (RuntimeException failure) {
        tx.writeIndependent(
            () -> {
              lock(reader, client, pkg);
              assignmentFailed(reader, client, pkg, "member", failure);
              return null;
            });
        org.slf4j.LoggerFactory.getLogger(getClass())
            .warn("Catalog assignment reconciliation failed for package {}", pkg);
      }
    }
  }

  private boolean reconcileMemberPackage(
      ResourceAccess.Reader reader, UUID client, UUID pkg, boolean update) {
    if (update) {
      // Match package-before-installation ordering used by selections, tickets and reports.
      db.rows(
          "SELECT id FROM resource.catalog_package WHERE tenant_id=:tenant AND id=:pkg FOR UPDATE",
          db.args("pkg", pkg));
      lock(reader, client, pkg);
    }
    var policy = assignments.effective(reader).get(pkg);
    if (policy != null && policy.mode().equals("optional")) policy = null;
    var rows =
        db.rows(
            "SELECT * FROM resource.catalog_installation WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:client AND package_id=:pkg"
                + (update ? " FOR UPDATE" : ""),
            db.args("owner", reader.account(), "client", client, "pkg", pkg));
    var row = rows.isEmpty() ? null : rows.getFirst();
    var old = row == null ? null : (ObjectNode) json(row, "document");
    var previous = old == null ? null : old.path("resource");
    policy = CatalogAssignments.atLeast(policy, previous, identity -> available(reader, identity));
    if (policy == null && old == null) {
      if (update) assignmentRecovered(reader, client, pkg, "member");
      return !update && hasAssignmentFailure(reader, client, pkg, "member");
    }
    var target = policy == null ? previous.path("identity") : policy.identity();
    String desired = old == null ? "ENABLED" : CatalogStatePolicy.desired(previous);
    // A desktop plugin is reconciled only on its next startup plan. Refreshing the
    // installation list must not undo explicit actions, including under legacy pins.
    boolean desktopPlugin =
        reader.desktop()
            && previous != null
            && "plugin".equals(previous.path("identity").path("kind").asString());
    if (desktopPlugin && policy != null)
      desired =
          switch (old.path("state").asString("")) {
            case "removed" -> "REMOVED";
            case "disabled" -> "DISABLED";
            default -> desired;
          };
    if (desktopPlugin && !desired.equals("ENABLED")) target = previous.path("identity");
    else if (policy != null && policy.mode().equals("required")) desired = "ENABLED";
    if (desired.equals("REMOVED")) target = previous.path("identity");
    String mode = policy == null ? desktop.currentMode(reader, pkg, row) : policy.mode();
    if (!available(reader, target)) {
      if (old == null) throw missing();
      target = previous.path("identity");
      desired = "REMOVED";
      mode = "optional";
    }
    if (old != null
        && target.equals(previous.path("identity"))
        && mode.equals(CatalogAssignments.mode(previous))
        && desired.equals(CatalogStatePolicy.desired(previous))) {
      if (update) assignmentRecovered(reader, client, pkg, "member");
      return !update && hasAssignmentFailure(reader, client, pkg, "member");
    }
    if (!update) return true;
    ObjectNode resource =
        desired.equals("REMOVED")
            ? (ObjectNode) previous.deepCopy()
            : ref(reader, admit(reader, target, true));
    long revision =
        row == null
            ? 1
            : CatalogStatePolicy.advance(number(row, "revision"), number(row, "revision"));
    resource.put("installationMode", mode);
    if (!desired.equals("REMOVED"))
      authorizeRevocationFallback(reader, client, previous, resource, policy);
    CatalogStatePolicy.dispatch(resource, revision, desired);
    var doc =
        JSON.createObjectNode()
            .put("clientId", client.toString())
            .put("installationRevision", revision)
            .put("selectionRevision", old == null ? 1 : old.path("selectionRevision").asLong() + 1)
            .put("generation", old == null ? 1 : old.path("generation").asLong() + 1)
            .put("state", "applying")
            .put("reportSource", "member");
    doc.set("resource", resource);
    if (row == null)
      db.update(
          "INSERT INTO resource.catalog_installation(id,tenant_id,owner_id,client_id,package_id,version_id,revision,document) VALUES(:id,:tenant,:o,:c,:p,:v,:rev,CAST(:doc AS jsonb))",
          db.args(
              "id",
              UuidV7.next(),
              "o",
              reader.account(),
              "c",
              client,
              "p",
              pkg,
              "v",
              uuid(resource.path("identity"), "versionId"),
              "rev",
              revision,
              "doc",
              doc.toString()));
    else saveInstallation(row, doc, revision);
    assignmentRecovered(reader, client, pkg, "member");
    return true;
  }

  private JsonNode page(
      ResourceAccess.Reader r,
      String scope,
      int limit,
      String cursor,
      String filter,
      Map<String, Object> a,
      String kind) {
    if (limit < 1
        || limit > 200
        || kind != null && !Set.of("plugin", "skill", "tool").contains(kind)) throw invalid();
    return tx.write(
        () -> {
          String where = " WHERE tenant_id=:tenant" + filter;
          if (kind != null) where += " AND document->'resource'->'identity'->>'kind'=:kind";
          a.put("kind", kind);
          var pos = cursors.decode(cursor, r, "catalog/" + scope, limit);
          if (pos == null) {
            var top =
                db.rows(
                    "SELECT id FROM resource.catalog_installation"
                        + where
                        + " ORDER BY id DESC LIMIT 1",
                    a);
            pos = cursors.initial(top.isEmpty() ? new UUID(0, 0) : (UUID) top.getFirst().get("id"));
          }
          a.put("after", pos.after());
          a.put("ceiling", pos.ceiling());
          a.put("limit", limit + 1);
          var rows =
              db.rows(
                  "SELECT * FROM resource.catalog_installation"
                      + where
                      + " AND id>:after AND id<=:ceiling ORDER BY id LIMIT :limit",
                  a);
          var n = JSON.createObjectNode();
          var items = n.putArray("items");
          for (var row : rows.subList(0, Math.min(rows.size(), limit)))
            items.add(json(row, "document"));
          if (rows.size() > limit)
            n.put(
                "nextCursor",
                cursors.encode(
                    r,
                    "catalog/" + scope,
                    limit,
                    new ResourceCursor.Position(
                        (UUID) rows.get(limit - 1).get("id"), pos.ceiling(), pos.expires())));
          return n;
        });
  }

  @org.springframework.scheduling.annotation.Scheduled(
      fixedDelayString = "${auriga.resource.catalog-cleanup-ms:60000}")
  public void retryCleanup() {
    var store = objects.get();
    if (store == null) return;
    for (UUID tenant : store.objectTenants())
      try {
        TenantContext.run(tenant, catalog::retryCleanup);
      } catch (RuntimeException failure) {
        retry();
      }
  }

  private static void retry() {
    org.slf4j.LoggerFactory.getLogger(CatalogDelivery.class).warn("Catalog cleanup will retry");
  }
}
