package auriga.resource.app;

import static auriga.resource.persistence.ResourceWorkflowStore.json;
import static auriga.resource.persistence.ResourceWorkflowStore.number;
import static auriga.resource.web.ResourceBody.*;

import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.events.EventPublisher;
import auriga.common.persistence.UuidV7;
import auriga.common.security.AurigaPrincipal;
import auriga.contracts.resource.v1.*;
import auriga.resource.api.*;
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

/**
 * Exact selections, authorized tickets and transactional outbox intents; node reports stay trusted.
 */
public final class CatalogDelivery implements UnifiedResourceResolution {
  private final ResourceStore tx;
  private final CatalogAssignments assignments;
  private final ResourceWorkflowStore db;
  private final ResourceAccess access;
  private final CatalogWorkflow catalog;
  private final ResourceDistributions legacy;
  private final Supplier<UnifiedResourceWorkspace> workspace;
  private final EventPublisher events;
  private final Clock clock;
  private final ResourceCursor cursors;
  private final Supplier<ResourceWorkspace> tenants;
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
      ResourceDistributions legacy,
      Supplier<UnifiedResourceWorkspace> workspace,
      EventPublisher events,
      Clock clock,
      ResourceCursor cursors,
      Supplier<ResourceWorkspace> tenants,
      Supplier<ObjectStore> objects) {
    this.tx = tx;
    this.db = db;
    this.access = access;
    this.catalog = catalog;
    this.legacy = legacy;
    this.workspace = workspace;
    this.events = events;
    this.clock = clock;
    this.cursors = cursors;
    this.tenants = tenants;
    this.objects = objects;
    this.assignments = new CatalogAssignments(db, access, catalog, workspace, events, clock);
  }

  private void validate(String type, JsonNode n) {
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

  private UnifiedResourceWorkspace workspace() {
    var w = workspace.get();
    if (w == null) throw new AurigaException(CommonErrors.UNAVAILABLE);
    return w;
  }

  private UUID client(AurigaPrincipal actor, ObjectNode body) {
    var c = uuid(body, "clientId");
    access.member(actor);
    if (actor.deviceId() != null && !actor.deviceId().equals(c.toString())) throw missing();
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

  private ObjectNode identity(ResourceAccess.Reader r, Map<String, Object> v) {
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
    var rev = legacy.revocations();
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

  Map<UUID, CatalogAssignments.Effective> sharedSelections(
      ResourceAccess.Reader reader, UUID pool) {
    return assignments.effective(reader, pool, pool != null);
  }

  Map<String, Object> placementVersion(
      ResourceAccess.Reader reader, JsonNode identity, boolean active, boolean latest) {
    var version = admit(reader, identity, active);
    if (active) CatalogManifest.requireLinux(json(version, "manifest"));
    if (latest) fresh(reader, version);
    return version;
  }

  void placementSelection(ObjectNode input) {
    validate("UnifiedSelection", input);
  }

  ObjectNode sharedRef(ResourceAccess.Reader reader, CatalogAssignments.Effective selection) {
    var value = ref(reader, admit(reader, selection.identity(), true));
    value.put("installationMode", selection.mode());
    return value;
  }

  private void saveInstallation(Map<String, Object> row, ObjectNode document, long revision) {
    db.update(
        """
        UPDATE resource.catalog_installation SET document=CAST(:doc AS jsonb),revision=:rev,version_id=:v,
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
    var now = clock.instant();
    var authorization =
        JSON.createObjectNode()
            .put("schemaVersion", 2)
            .put("purpose", "downgrade")
            .put("authorizationId", UuidV7.next().toString())
            .put("ownerId", reader.account().toString())
            .put("instanceId", client.toString())
            .put("fromReleaseSequence", high)
            .put("toReleaseSequence", resource.path("releaseSequence").asLong())
            .put("issuedAt", ResourceSigning.time(now))
            .put("expiresAt", ResourceSigning.time(now.plusSeconds(600)))
            .put("reason", "revocation");
    authorization.set("identity", resource.path("identity"));
    resource.set("downgradeAuthorization", catalog.signDowngrade(authorization));
  }

  private void refreshDowngrade(ObjectNode resource) {
    if (!resource.has("downgradeAuthorization")) return;
    var authorization = (ObjectNode) resource.path("downgradeAuthorization").deepCopy();
    if (Instant.parse(authorization.path("expiresAt").asString())
        .isAfter(clock.instant().plusSeconds(30))) return;
    authorization.put("issuedAt", ResourceSigning.time(clock.instant()));
    authorization.put("expiresAt", ResourceSigning.time(clock.instant().plusSeconds(600)));
    // Renew the same one-use grant, never mint a fresh ID on a retry.
    resource.set("downgradeAuthorization", catalog.signDowngrade(authorization));
  }

  public JsonNode select(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    validate("UnifiedInstallationInput", body);
    UUID c = client(actor, body);
    var instance = access.installationInstance(actor);
    if (instance.isPresent()) return selectCloud(actor, c, instance.get(), body, key, etag);
    var selection = body.path("selection");
    var id = selection.path("identity");
    UUID p = uuid(id, "packageId");
    String action = selection.path("action").asString();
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
          CatalogAssignments.check(
              assignments.effective(r, c, memberCloud(r, c)).get(p),
              id,
              number(version, "release_sequence"),
              action);
        },
        r -> {
          lock(r, c, p);
          var v = admit(r, id, Set.of("install", "enable").contains(action));
          var policy = assignments.effective(r, c, memberCloud(r, c)).get(p);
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
          CatalogAssignments.check(policy, id, number(v, "release_sequence"), action);
          if (Set.of("install", "enable").contains(action)
              && (policy == null || policy.mode().equals("optional"))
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
              .put("installationMode", policy == null ? "optional" : policy.mode());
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
          return n;
        });
  }

  private ObjectNode bound(
      ResourceAccess.Reader r, UUID c, JsonNode body, String etag, boolean active) {
    var id = body.path("identity");
    // Match the package-before-installation lock order used by selection updates.
    var version = admit(r, id, active);
    // Preserve removal acknowledgements without allowing a retired plug-in to be reactivated.
    if (version.get("cleanup_state") != null && !"removed".equals(body.path("state").asString("")))
      throw missing();
    var row = installation(r, c, uuid(id, "packageId"));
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
        r -> bound(r, c, body, etag, true),
        r -> {
          var doc = bound(r, c, body, etag, true);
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
    n.set("revocations", legacy.revocations());
    return n;
  }

  public InputStream download(
      AurigaPrincipal actor, ObjectNode body, String key, String etag, boolean range) {
    validate("UnifiedDownloadInput", body);
    UUID c = client(actor, body);
    if (range || key == null || etag == null || !key.matches("[\\x21-\\x7E]{1,128}"))
      throw invalid();
    var r = access.member(actor);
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
        r -> bound(r, c, body, etag, true),
        r -> {
          var doc = bound(r, c, body, etag, true);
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
        r -> bound(r, c, body, etag, false),
        r -> {
          var doc = bound(r, c, body, etag, false);
          // Member plugin reports describe native DSH facts, not acknowledgements of cloud intent.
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
          if (Set.of("applied", "disabled", "removed").contains(state)
              && (pluginObservation
                  ? doc.path("generation").asLong() != body.path("observedGeneration").asLong()
                  : !CatalogStatePolicy.acknowledged(
                      doc.path("resource"),
                      doc.path("selectionRevision").asLong(),
                      doc.path("generation").asLong(),
                      body,
                      "member"))) throw CatalogStatePolicy.conflict();
          // The contract requires member; the server never derives node trust from this body.
          var report = body.deepCopy();
          report.put("reportSource", "member");
          doc.set("report", report);
          doc.put("state", state);
          if (Set.of("applied", "disabled", "removed").contains(state))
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
    var r = access.member(actor);
    var instance = access.installationInstance(actor);
    if (instance.isPresent())
      return cloudInstallations(actor, c, instance.get(), kind, limit, cursor);
    reconcileMember(r, c);
    var result =
        (ObjectNode)
            page(
                r,
                "installations/" + c + "/" + kind,
                limit,
                cursor,
                "catalog_installation",
                " AND owner_id=:owner AND client_id=:client",
                db.args("owner", r.account(), "client", c),
                kind,
                false);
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

  private UnifiedResourceWorkspace.Snapshot marketSnapshot(
      AurigaPrincipal actor, ResourceAccess.Reader reader, UUID instance) {
    if (access.installationInstance(actor).filter(instance::equals).isEmpty()) throw missing();
    var snapshot = workspace().snapshot(reader.tenant(), instance);
    if (!instance.equals(snapshot.instance()) || !reader.account().equals(snapshot.owner()))
      throw missing();
    if (snapshot.node() == null) throw new AurigaException(CommonErrors.UNAVAILABLE);
    return snapshot;
  }

  private String marketPolicies(ResourceAccess.Reader reader, UUID instance) {
    var rules = JSON.createObjectNode();
    assignments
        .effective(reader, instance, true)
        .forEach(
            (pkg, policy) ->
                rules
                    .putObject(pkg.toString())
                    .put("mode", policy.mode())
                    .set("identity", policy.identity()));
    return ResourceOperations.hash(ResourceSigning.canonical(rules));
  }

  private Map<String, Object> marketPending(UnifiedResourceWorkspace.Snapshot snapshot) {
    var rows =
        db.rows(
            "SELECT * FROM resource.catalog_distribution WHERE tenant_id=:tenant AND instance_id=:instance AND selection_revision>:selection AND lifecycle='pending' ORDER BY selection_revision DESC LIMIT 1",
            db.args("instance", snapshot.instance(), "selection", snapshot.selectionRevision()));
    return rows.isEmpty() ? null : rows.getFirst();
  }

  private boolean marketCurrent(
      Map<String, Object> row,
      UnifiedResourceWorkspace.Snapshot snapshot,
      ResourceAccess.Reader owner) {
    var intent = marketIntent(row);
    return snapshot.owner().equals(row.get("owner_id"))
        && Objects.equals(snapshot.node(), row.get("node_id"))
        && snapshot.selectionRevision() == intent.path("baseSelection").asLong(-1)
        && access.currentInstallationDevice(owner, uuid(intent, "deviceId"), snapshot.instance())
        && intent.path("policies").asString().equals(marketPolicies(owner, snapshot.instance()));
  }

  private JsonNode marketIntent(Map<String, Object> row) {
    return json(row, "resolution").path("marketIntent");
  }

  private JsonNode selectCloud(
      AurigaPrincipal actor, UUID did, UUID instance, ObjectNode body, String key, String etag) {
    var selection = body.path("selection");
    var identity = selection.path("identity");
    var pkg = uuid(identity, "packageId");
    var action = selection.path("action").asString();
    if (!Set.of("install", "enable", "disable", "remove").contains(action)
        || !Set.of("plugin", "skill").contains(identity.path("kind").asString())) throw invalid();
    return catalog.mutate(
        actor,
        ResourceAccess.READ,
        false,
        "market/" + instance + "/" + did + "/" + pkg,
        key,
        etag,
        body,
        r -> {
          db.lock("catalog-assignments");
          db.lock("catalog-distribution/" + instance);
          var snapshot = marketSnapshot(actor, r, instance);
          boolean active = Set.of("install", "enable").contains(action);
          var version = admit(r, identity, active);
          if (active) CatalogManifest.requireLinux(json(version, "manifest"));
          CatalogAssignments.check(
              assignments.effective(r, snapshot.instance(), true).get(pkg),
              identity,
              number(version, "release_sequence"),
              action);
        },
        r -> {
          var snapshot = marketSnapshot(actor, r, instance);
          synchronize(snapshot);
          var pending = marketPending(snapshot);
          if (pending != null
              && (marketIntent(pending).isMissingNode() || marketCurrent(pending, snapshot, r)))
            throw conflict();

          var row = cloudRow(instance, pkg);
          if (row != null && !r.account().equals(row.get("owner_id"))) throw missing();
          match(etag, row == null ? 0 : number(row, "revision"));
          if (!action.equals("install")) {
            if (row == null || !json(row, "resource").path("identity").equals(identity))
              throw missing();
            boolean collected = row.get("collected_generation") != null;
            if (collected
                ? !action.equals("enable")
                : number(row, "selection_revision") != snapshot.selectionRevision())
              throw missing();
          }

          var input = JSON.createObjectNode().put("instanceId", instance.toString());
          input.putArray("selections").add(selection);
          var intent =
              JSON.createObjectNode()
                  .put("packageId", pkg.toString())
                  .put("deviceId", did.toString())
                  .put("nodeId", snapshot.node().toString())
                  .put("baseSelection", snapshot.selectionRevision())
                  .put("policies", marketPolicies(r, instance));
          var doc =
              createDistribution(
                  r, input, "\"" + snapshot.selectionRevision() + "\"", true, intent);
          var distribution =
              db.row(
                  "SELECT resolution FROM resource.catalog_distribution WHERE tenant_id=:tenant AND id=:id",
                  db.args("id", uuid(doc, "distributionId")));
          return marketRow(
              did,
              distributedResource(distribution, pkg),
              doc.path("selectionRevision").asLong(),
              doc.path("generation").asLong(),
              "applying");
        });
  }

  private JsonNode distributedResource(Map<String, Object> row, UUID pkg) {
    for (var item : json(row, "resolution").path("resources"))
      if (uuid(item.path("identity"), "packageId").equals(pkg)) return item;
    throw conflict();
  }

  private ObjectNode marketRow(
      UUID did, JsonNode resource, long selection, long generation, String state) {
    return JSON.createObjectNode()
        .put("clientId", did.toString())
        .put("installationRevision", resource.path("installationRevision").asLong())
        .put("selectionRevision", selection)
        .put("generation", generation)
        .put("state", state)
        .put("reportSource", "node")
        .set("resource", resource);
  }

  private JsonNode observedMarketRow(
      UUID did, Map<String, Object> row, UnifiedResourceWorkspace.Snapshot snapshot) {
    var resource = json(row, "resource");
    if (row.get("collected_generation") != null) {
      // The durable CAS tombstone represents a completed removal, not a current node report.
      if (!CatalogStatePolicy.desired(resource).equals("REMOVED")
          || snapshot.resources().stream()
              .anyMatch(
                  ref ->
                      ref.getIdentity()
                          .getPackageId()
                          .equals(resource.path("identity").path("packageId").asString())))
        return null;
      return marketRow(
          did,
          resource,
          number(row, "selection_revision"),
          number(row, "collected_generation"),
          "removed");
    }
    var expected =
        snapshot.resources().stream().filter(ref -> sameInstallation(resource, ref)).findFirst();
    if (expected.isEmpty()) return null;
    var result =
        marketRow(did, resource, snapshot.selectionRevision(), snapshot.generation(), "applying");
    for (var report : snapshot.reports()) {
      if (!CatalogStatePolicy.currentNodeReport(expected.get(), snapshot, report)) continue;
      result
          .put("state", report.getState())
          .set("report", nodeReport(report, resource.path("identity")));
      break;
    }
    return result;
  }

  private JsonNode cloudInstallations(
      AurigaPrincipal actor, UUID did, UUID instance, String kind, int limit, String cursor) {
    if (limit < 1
        || limit > 200
        || kind != null && !Set.of("plugin", "skill", "tool").contains(kind)) throw invalid();
    return tx.write(
        () -> {
          db.lock("catalog-assignments");
          db.lock("catalog-distribution/" + instance);
          var reader = access.member(actor);
          var snapshot = marketSnapshot(actor, reader, instance);
          synchronize(snapshot);
          var pending = marketPending(snapshot);
          UUID pendingPkg =
              pending != null
                      && !marketIntent(pending).isMissingNode()
                      && marketCurrent(pending, snapshot, reader)
                  ? uuid(marketIntent(pending), "packageId")
                  : null;
          String where =
              " FROM resource.catalog_package p LEFT JOIN resource.catalog_instance_installation i ON i.tenant_id=p.tenant_id AND i.package_id=p.id AND i.instance_id=:instance AND i.owner_id=:owner WHERE p.tenant_id=:tenant AND (p.id=CAST(:pending AS uuid) OR (i.selection_revision=:selection AND i.collected_generation IS NULL) OR i.collected_generation<=:generation)"
                  + catalog.visible(reader)
                  + (kind == null ? "" : " AND p.kind=:kind");
          var args =
              catalog.args(
                  reader,
                  "instance",
                  instance,
                  "owner",
                  reader.account(),
                  "pending",
                  pendingPkg,
                  "selection",
                  snapshot.selectionRevision(),
                  "generation",
                  snapshot.generation(),
                  "kind",
                  kind);
          String scope = "catalog/market/" + instance + "/" + did + "/" + kind;
          var position = cursors.decode(cursor, reader, scope, limit);
          if (position == null) {
            var top = db.rows("SELECT p.id" + where + " ORDER BY p.id DESC LIMIT 1", args);
            position =
                cursors.initial(top.isEmpty() ? new UUID(0, 0) : (UUID) top.getFirst().get("id"));
          }
          args.put("after", position.after());
          args.put("ceiling", position.ceiling());
          args.put("limit", limit + 1);
          var rows =
              db.rows(
                  "SELECT p.id AS market_package,i.*"
                      + where
                      + " AND p.id>:after AND p.id<=:ceiling ORDER BY p.id LIMIT :limit",
                  args);
          var result = JSON.createObjectNode();
          var items = result.putArray("items");
          for (var row : rows.subList(0, Math.min(rows.size(), limit))) {
            var pkg = (UUID) row.get("market_package");
            var item =
                pkg.equals(pendingPkg)
                    ? marketRow(
                        did,
                        distributedResource(pending, pkg),
                        number(pending, "selection_revision"),
                        json(pending, "document").path("generation").asLong(),
                        "applying")
                    : observedMarketRow(did, row, snapshot);
            if (item != null) items.add(item);
          }
          if (rows.size() > limit)
            result.put(
                "nextCursor",
                cursors.encode(
                    reader,
                    scope,
                    limit,
                    new ResourceCursor.Position(
                        (UUID) rows.get(limit - 1).get("market_package"),
                        position.ceiling(),
                        position.expires())));
          return installationFailures(result, reader, instance, kind, "instance");
        });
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
        || scope != null && !Set.of("tenant", "member", "group", "instance").contains(scope)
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

  private boolean memberCloud(ResourceAccess.Reader reader, UUID client) {
    var rules =
        db.rows(
            "SELECT id FROM resource.catalog_assignment WHERE tenant_id=:tenant AND scope='instance' AND target_id=:client AND active LIMIT 1",
            db.args("client", client));
    if (rules.isEmpty()) return false;
    var snapshot = workspace().snapshot(reader.tenant(), client);
    if (!snapshot.owner().equals(reader.account())) throw missing();
    return true;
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
              ids.addAll(
                  assignments.effective(reader, client, memberCloud(reader, client)).keySet());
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
    var policy = assignments.effective(reader, client, memberCloud(reader, client)).get(pkg);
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
    if (policy != null && policy.mode().equals("required")) desired = "ENABLED";
    if (desired.equals("REMOVED")) target = previous.path("identity");
    String mode = policy == null ? "optional" : policy.mode();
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

  private ResolveUnifiedResourcesResponse reconcileAssignments(
      ResolveUnifiedResourcesRequest request) {
    if (!TenantContext.require().toString().equals(request.getTenantId())) throw missing();
    return tx.write(
        () -> {
          db.lock("catalog-assignments");
          UUID instance = UUID.fromString(request.getInstanceId());
          db.lock("catalog-distribution/" + instance);
          var snapshot = workspace().snapshot(TenantContext.require(), instance);
          if (!snapshot.owner().toString().equals(request.getOwnerId())
              || snapshot.node() == null
              || !snapshot.node().toString().equals(request.getNodeId())
              || snapshot.selectionRevision() != request.getSelectionRevision()) throw conflict();
          synchronize(snapshot);
          var pending =
              db.rows(
                  "SELECT * FROM resource.catalog_distribution WHERE tenant_id=:tenant AND instance_id=:instance AND selection_revision>:revision AND lifecycle='pending' ORDER BY selection_revision DESC LIMIT 1",
                  db.args("instance", instance, "revision", snapshot.selectionRevision()));
          var market =
              !pending.isEmpty() && !marketIntent(pending.getFirst()).isMissingNode()
                  ? pending.getFirst()
                  : null;
          var reader =
              market != null && snapshot.owner().equals(market.get("owner_id"))
                  ? access.targetForPendingMarket(TenantContext.require(), snapshot.owner())
                  : access.target(TenantContext.require(), snapshot.owner());
          if (market != null) {
            if (reader != null && marketCurrent(market, snapshot, reader))
              return assignmentResolution(reader, market);
            supersedeMarket(market);
            if (reader == null) return null;
            pending = List.of();
          }
          var policies = assignments.effective(reader, instance, true);
          var previous = new LinkedHashMap<UUID, UnifiedResourceRef>();
          snapshot
              .resources()
              .forEach(ref -> previous.put(UUID.fromString(ref.getIdentity().getPackageId()), ref));
          var packages = new TreeSet<UUID>(previous.keySet());
          packages.addAll(policies.keySet());
          db.rows(
                  "SELECT package_id FROM resource.catalog_assignment_failure WHERE tenant_id=:tenant AND owner_id=:owner AND target_id=:target AND scope='instance'",
                  db.args("owner", reader.account(), "target", instance))
              .forEach(row -> packages.add((UUID) row.get("package_id")));
          boolean retryAssignments = false;
          var input = JSON.createObjectNode().put("instanceId", instance.toString());
          var selections = input.putArray("selections");
          for (UUID pkg : packages) {
            var policy = policies.get(pkg);
            if (policy != null && policy.mode().equals("optional")) policy = null;
            var old = previous.get(pkg);
            if (old == null && policy != null && policy.mode().equals("default")) {
              var history = priorCloudResource(instance, snapshot.owner(), pkg, null);
              if (history != null && CatalogStatePolicy.desired(history).equals("REMOVED")) {
                assignmentRecovered(reader, instance, pkg, "instance");
                continue;
              }
            }
            String oldMode =
                old == null || old.getInstallationMode().isEmpty()
                    ? "optional"
                    : old.getInstallationMode();
            if (old != null) {
              var installed =
                  JSON.createObjectNode()
                      .put("releaseSequence", old.getReleaseSequence())
                      .put("desiredState", CatalogStatePolicy.desired(old));
              installed.set("identity", identityFromProto(old.getIdentity()));
              policy =
                  CatalogAssignments.atLeast(
                      policy, installed, identity -> available(reader, identity));
            }
            if (policy == null
                && oldMode.equals("optional")
                && (old == null || available(reader, identityFromProto(old.getIdentity())))) {
              assignmentRecovered(reader, instance, pkg, "instance");
              continue;
            }
            String desired = old == null ? "ENABLED" : CatalogStatePolicy.desired(old);
            if (policy != null && policy.mode().equals("required")) desired = "ENABLED";
            var id = policy == null ? identityFromProto(old.getIdentity()) : policy.identity();
            if (desired.equals("REMOVED")) id = identityFromProto(old.getIdentity());
            if (!available(reader, id)) {
              if (old == null) continue;
              desired = "REMOVED";
              id = identityFromProto(old.getIdentity());
              policy = null;
            }
            // Validate each package before combining it with independent healthy selections.
            if (!desired.equals("REMOVED")) {
              try {
                var candidate = ref(reader, admit(reader, id, true));
                var history = priorCloudResource(instance, snapshot.owner(), pkg, null);
                if (history != null) {
                  authorizeRevocationFallback(reader, instance, history, candidate, policy);
                } else if (old != null) {
                  var prior =
                      JSON.createObjectNode()
                          .put(
                              "releaseSequence",
                              Math.max(
                                  old.getReleaseSequence(),
                                  old.getDowngradeAuthorization().getFromReleaseSequence()));
                  prior.set("identity", identityFromProto(old.getIdentity()));
                  authorizeRevocationFallback(reader, instance, prior, candidate, policy);
                }
              } catch (RuntimeException failure) {
                assignmentFailed(reader, instance, pkg, "instance", failure);
                retryAssignments = true;
                org.slf4j.LoggerFactory.getLogger(getClass())
                    .warn("Cloud assignment reconciliation failed for package {}", pkg);
                continue;
              }
            }
            assignmentRecovered(reader, instance, pkg, "instance");
            String mode = policy == null ? "optional" : policy.mode();
            if (old != null
                && CatalogProtocol.identity(id).equals(old.getIdentity())
                && mode.equals(oldMode)
                && desired.equals(CatalogStatePolicy.desired(old))) continue;
            selections.add(
                JSON.createObjectNode()
                    .put(
                        "action",
                        desired.equals("ENABLED")
                            ? "install"
                            : desired.equals("DISABLED") ? "disable" : "remove")
                    .set("identity", id));
          }
          if (!pending.isEmpty()
              && !selections.isEmpty()
              && selections.equals(json(pending.getFirst(), "document").path("selections"))) {
            boolean sameModes = true;
            for (var resource : json(pending.getFirst(), "resolution").path("resources")) {
              if (!java.util.stream.StreamSupport.stream(selections.spliterator(), false)
                  .anyMatch(
                      choice ->
                          choice
                              .path("identity")
                              .path("packageId")
                              .equals(resource.path("identity").path("packageId")))) continue;
              var policy = policies.get(uuid(resource.path("identity"), "packageId"));
              String expected =
                  policy == null
                          || policy.mode().equals("required")
                              && CatalogStatePolicy.desired(resource).equals("REMOVED")
                      ? "optional"
                      : policy.mode();
              sameModes &= CatalogAssignments.mode(resource).equals(expected);
            }
            if (sameModes)
              return assignmentResolution(reader, pending.getFirst()).toBuilder()
                  .setAssignmentRetryRequired(retryAssignments)
                  .build();
          }
          if (selections.isEmpty()) {
            db.update(
                "UPDATE resource.catalog_distribution SET lifecycle='superseded',next_reconcile_at=NULL WHERE tenant_id=:tenant AND instance_id=:instance AND lifecycle='pending'",
                db.args("instance", instance));
            return ResolveUnifiedResourcesResponse.newBuilder()
                .setSelectionRevision(snapshot.selectionRevision())
                .setAssignmentRetryRequired(retryAssignments)
                .setAllowPersonalPlugins(reader.personalPlugins())
                .build();
          }
          var view =
              createDistribution(reader, input, "\"" + snapshot.selectionRevision() + "\"", false);
          var row =
              db.row(
                  "SELECT * FROM resource.catalog_distribution WHERE tenant_id=:tenant AND id=:id",
                  db.args("id", uuid(view, "distributionId")));
          return assignmentResolution(reader, row).toBuilder()
              .setAssignmentRetryRequired(retryAssignments)
              .build();
        });
  }

  private ObjectNode identityFromProto(UnifiedResourceIdentity identity) {
    return JSON.createObjectNode()
        .put("tenantId", identity.getTenantId())
        .put("packageId", identity.getPackageId())
        .put("versionId", identity.getVersionId())
        .put("version", identity.getVersion())
        .put("kind", identity.getKind())
        .put("manifestDigest", identity.getManifestDigest());
  }

  private ResolveUnifiedResourcesResponse assignmentResolution(
      ResourceAccess.Reader reader, Map<String, Object> row) {
    var result =
        ResolveUnifiedResourcesResponse.newBuilder()
            .setSelectionRevision(number(row, "selection_revision"))
            .setAllowPersonalPlugins(reader.personalPlugins())
            .setRevocations(ResourceProtocol.revocations(legacy.revocations()));
    json(row, "document")
        .path("selections")
        .forEach(s -> result.addSelections(CatalogProtocol.selection(s)));
    json(row, "resolution")
        .path("resources")
        .forEach(r -> result.addResources(CatalogProtocol.ref(r)));
    return result.build();
  }

  private JsonNode page(
      ResourceAccess.Reader r,
      String scope,
      int limit,
      String cursor,
      String table,
      String filter,
      Map<String, Object> a,
      String kind,
      boolean distribution) {
    if (limit < 1
        || limit > 200
        || kind != null && !Set.of("plugin", "skill", "tool").contains(kind)) throw invalid();
    return tx.write(
        () -> {
          String where = " WHERE tenant_id=:tenant" + filter;
          if (kind != null)
            where +=
                distribution
                    ? " AND EXISTS(SELECT 1 FROM jsonb_array_elements(document->'selections') s WHERE s->'identity'->>'kind'=:kind)"
                    : " AND document->'resource'->'identity'->>'kind'=:kind";
          a.put("kind", kind);
          var pos = cursors.decode(cursor, r, "catalog/" + scope, limit);
          if (pos == null) {
            var top =
                db.rows(
                    "SELECT id FROM resource." + table + where + " ORDER BY id DESC LIMIT 1", a);
            pos = cursors.initial(top.isEmpty() ? new UUID(0, 0) : (UUID) top.getFirst().get("id"));
          }
          a.put("after", pos.after());
          a.put("ceiling", pos.ceiling());
          a.put("limit", limit + 1);
          var rows =
              db.rows(
                  "SELECT * FROM resource."
                      + table
                      + where
                      + " AND id>:after AND id<=:ceiling ORDER BY id LIMIT :limit",
                  a);
          var n = JSON.createObjectNode();
          if (distribution)
            n.put(
                "total",
                number(
                    db.row(
                        "SELECT COUNT(*) AS total FROM resource."
                            + table
                            + where
                            + " AND id<=:ceiling",
                        a),
                    "total"));
          var items = n.putArray("items");
          for (var row : rows.subList(0, Math.min(rows.size(), limit)))
            items.add(distribution ? distributionView(r, row) : json(row, "document"));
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

  private Map<String, Object> cloudRow(UUID instance, UUID pkg) {
    var rows =
        db.rows(
            "SELECT * FROM resource.catalog_instance_installation WHERE tenant_id=:tenant AND instance_id=:instance AND package_id=:pkg FOR UPDATE",
            db.args("instance", instance, "pkg", pkg));
    return rows.isEmpty() ? null : rows.getFirst();
  }

  private JsonNode priorCloudResource(UUID instance, UUID owner, UUID pkg, JsonNode retained) {
    if (retained != null) return retained;
    var row = cloudRow(instance, pkg);
    return row != null && owner.equals(row.get("owner_id")) ? json(row, "resource") : null;
  }

  private LinkedHashMap<UUID, ObjectNode> cloudResources(
      UUID instance, UUID owner, long selection) {
    var resources = new LinkedHashMap<UUID, ObjectNode>();
    for (var row :
        db.rows(
            "SELECT * FROM resource.catalog_instance_installation WHERE tenant_id=:tenant AND instance_id=:instance AND selection_revision=:selection AND collected_generation IS NULL ORDER BY package_id FOR UPDATE",
            db.args("instance", instance, "selection", selection))) {
      if (!owner.equals(row.get("owner_id"))) throw missing();
      resources.put((UUID) row.get("package_id"), (ObjectNode) json(row, "resource"));
    }
    return resources;
  }

  private void saveCloud(
      UUID instance, UUID owner, long selection, ObjectNode resource, boolean changed) {
    db.update(
        "INSERT INTO resource.catalog_instance_installation(id,tenant_id,instance_id,owner_id,package_id,revision,resource,selection_revision) VALUES(:id,:tenant,:instance,:owner,:pkg,:revision,CAST(:resource AS jsonb),:selection) ON CONFLICT(tenant_id,instance_id,package_id) DO UPDATE SET owner_id=EXCLUDED.owner_id,revision=EXCLUDED.revision,resource=EXCLUDED.resource,selection_revision=EXCLUDED.selection_revision,collected_generation=CASE WHEN :changed THEN NULL ELSE catalog_instance_installation.collected_generation END",
        db.args(
            "id",
            UuidV7.next(),
            "instance",
            instance,
            "owner",
            owner,
            "pkg",
            uuid(resource.path("identity"), "packageId"),
            "revision",
            resource.path("installationRevision").asLong(),
            "resource",
            resource.toString(),
            "selection",
            selection,
            "changed",
            changed));
  }

  private long reserve(UUID instance, UUID pkg) {
    var rows =
        db.rows(
            "INSERT INTO resource.catalog_instance_counter(tenant_id,instance_id,package_id,revision) VALUES(:tenant,:instance,:pkg,1) ON CONFLICT(tenant_id,instance_id,package_id) DO UPDATE SET revision=catalog_instance_counter.revision+1 WHERE catalog_instance_counter.revision<:maximum RETURNING revision",
            db.args("instance", instance, "pkg", pkg, "maximum", ResourceOperations.MAX));
    if (rows.isEmpty()) throw CatalogStatePolicy.conflict();
    return number(rows.getFirst(), "revision");
  }

  private boolean sameInstallation(JsonNode expected, UnifiedResourceRef actual) {
    return CatalogProtocol.identity(expected.path("identity")).equals(actual.getIdentity())
        && CatalogAssignments.mode(expected)
            .equals(
                actual.getInstallationMode().isEmpty() ? "optional" : actual.getInstallationMode())
        && expected.path("installationRevision").asLong() == actual.getInstallationRevision()
        && CatalogStatePolicy.desired(expected).equals(CatalogStatePolicy.desired(actual));
  }

  /** Only the trusted workspace spec promotes an intent into the applied installation ledger. */
  private void synchronize(UnifiedResourceWorkspace.Snapshot snapshot) {
    var rows =
        db.rows(
            "SELECT * FROM resource.catalog_distribution WHERE tenant_id=:tenant AND instance_id=:instance AND selection_revision=:selection",
            db.args("instance", snapshot.instance(), "selection", snapshot.selectionRevision()));
    if (rows.isEmpty()) return;
    var row = rows.getFirst();
    if (!snapshot.owner().equals(row.get("owner_id"))
        || !Objects.equals(snapshot.node(), row.get("node_id"))) throw conflict();
    db.update(
        "UPDATE resource.catalog_distribution SET lifecycle='superseded',next_reconcile_at=NULL WHERE tenant_id=:tenant AND instance_id=:instance AND lifecycle='active' AND id<>:id",
        db.args("instance", snapshot.instance(), "id", row.get("id")));
    db.update(
        "UPDATE resource.catalog_distribution SET lifecycle='active' WHERE tenant_id=:tenant AND id=:id",
        db.args("id", row.get("id")));
    var resolution = hydrateExpectations(row);
    for (var item : resolution.path("resources")) {
      if (snapshot.resources().stream().noneMatch(actual -> sameInstallation(item, actual)))
        continue;
      var previous = cloudRow(snapshot.instance(), uuid(item.path("identity"), "packageId"));
      boolean changed =
          previous == null
              || number(previous, "revision") != item.path("installationRevision").asLong()
              || !CatalogStatePolicy.desired(json(previous, "resource"))
                  .equals(CatalogStatePolicy.desired(item));
      saveCloud(
          snapshot.instance(),
          snapshot.owner(),
          snapshot.selectionRevision(),
          (ObjectNode) item,
          changed);
    }
  }

  public JsonNode distribute(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    validate("UnifiedDistributionInput", body);
    UUID instance = uuid(body, "instanceId");
    return catalog.mutate(
        actor,
        "resource.distributions.manage",
        true,
        "distribution/" + instance,
        key,
        etag,
        body,
        r -> workspace().snapshot(r.tenant(), instance),
        r -> createDistribution(r, body, etag, true));
  }

  private JsonNode createDistribution(
      ResourceAccess.Reader r, ObjectNode body, String etag, boolean manual) {
    return createDistribution(r, body, etag, manual, null);
  }

  private ObjectNode createDistribution(
      ResourceAccess.Reader r, ObjectNode body, String etag, boolean manual, ObjectNode market) {
    db.lock("catalog-assignments");
    body = body.deepCopy();
    UUID instance = uuid(body, "instanceId");
    db.lock("catalog-distribution/" + instance);
    var snapshot = workspace().snapshot(r.tenant(), instance);
    match(etag, snapshot.selectionRevision());
    if (snapshot.node() == null) throw new AurigaException(CommonErrors.UNAVAILABLE);
    if (market != null
        && (!r.account().equals(snapshot.owner())
            || !uuid(market, "nodeId").equals(snapshot.node()))) throw missing();
    var owner = access.target(r.tenant(), snapshot.owner());
    synchronize(snapshot);
    var policies = assignments.effective(owner, instance, true);
    long revision =
        Math.max(
                snapshot.selectionRevision(),
                number(
                    db.row(
                        "SELECT COALESCE(max(selection_revision),0) AS revision FROM resource.catalog_distribution WHERE tenant_id=:tenant AND instance_id=:instance",
                        db.args("instance", instance)),
                    "revision"))
            + 1;
    if (revision > ResourceOperations.MAX) throw conflict();
    UUID id = UuidV7.next();
    var resolution = JSON.createObjectNode().put("selectionRevision", revision);
    // Private resolution metadata survives retries. The distribution document and event stay
    // unchanged.
    if (market != null) resolution.set("marketIntent", market);
    var resources = resolution.putArray("resources");
    var retained = cloudResources(instance, snapshot.owner(), snapshot.selectionRevision());
    policies.replaceAll(
        (pkg, policy) ->
            CatalogAssignments.atLeast(
                policy, retained.get(pkg), identity -> available(owner, identity)));
    var requested = new HashSet<UUID>();
    body.path("selections")
        .forEach(item -> requested.add(uuid(item.path("identity"), "packageId")));
    if (manual) {
      for (var entry : policies.entrySet()) {
        var policy = entry.getValue();
        if (policy.mode().equals("optional") || requested.contains(entry.getKey())) continue;
        var old = retained.get(entry.getKey());
        if (old == null && policy.mode().equals("default")) {
          var history = priorCloudResource(instance, snapshot.owner(), entry.getKey(), null);
          if (history != null && CatalogStatePolicy.desired(history).equals("REMOVED")) continue;
        }
        String desired =
            policy.mode().equals("default") && old != null
                ? CatalogStatePolicy.desired(old)
                : "ENABLED";
        var identity = desired.equals("REMOVED") ? old.path("identity") : policy.identity();
        if (old == null
            || !old.path("identity").equals(identity)
            || !CatalogAssignments.mode(old).equals(policy.mode())
            || !CatalogStatePolicy.desired(old).equals(desired))
          ((tools.jackson.databind.node.ArrayNode) body.path("selections"))
              .add(
                  JSON.createObjectNode()
                      .put(
                          "action",
                          desired.equals("ENABLED")
                              ? "install"
                              : desired.equals("REMOVED") ? "remove" : "disable")
                      .set("identity", identity));
      }
      for (var entry : retained.entrySet()) {
        var policy = policies.get(entry.getKey());
        var old = entry.getValue();
        if (requested.contains(entry.getKey())
            || policy != null && !policy.mode().equals("optional")
            || CatalogAssignments.mode(old).equals("optional")) continue;
        String desired = CatalogStatePolicy.desired(old);
        try {
          admit(owner, old.path("identity"), true);
        } catch (AurigaException e) {
          if (!e.errorCode().equals(CommonErrors.NOT_FOUND)) throw e;
          desired = "REMOVED";
        }
        ((tools.jackson.databind.node.ArrayNode) body.path("selections"))
            .add(
                JSON.createObjectNode()
                    .put(
                        "action",
                        desired.equals("ENABLED")
                            ? "install"
                            : desired.equals("DISABLED") ? "disable" : "remove")
                    .set("identity", old.path("identity")));
      }
    }
    if (body.path("selections").size() > 128) throw conflict();
    var selected = new HashSet<UUID>();
    var grants = new LinkedHashMap<UUID, JsonNode>();
    for (var s : body.path("selections")) {
      UUID p = uuid(s.path("identity"), "packageId");
      if (!selected.add(p)) throw invalid();
      boolean userSelection = manual && requested.contains(p);
      boolean enabling = Set.of("install", "enable").contains(s.path("action").asString());
      if (userSelection)
        CatalogAssignments.check(
            policies.get(p),
            s.path("identity"),
            number(admit(owner, s.path("identity"), false), "release_sequence"),
            s.path("action").asString());
      var policy = policies.get(p);
      var v =
          enabling || userSelection || (policy != null && !policy.mode().equals("optional"))
              ? admit(
                  owner,
                  s.path("identity"),
                  enabling || (policy != null && !policy.mode().equals("optional")))
              : null;
      ObjectNode resource;
      if (enabling) {
        if (userSelection
            && (policy == null || policy.mode().equals("optional"))
            && !enableInstalled(retained.get(p), s)) fresh(owner, v);
        CatalogManifest.requireLinux(json(v, "manifest"));
        resource = ref(owner, v);
        var installed = retained.get(p);
        if (installed != null
            && !CatalogStatePolicy.desired(installed).equals("REMOVED")
            && available(owner, installed.path("identity"))
            && resource.path("releaseSequence").asLong()
                < installed.path("releaseSequence").asLong()) throw conflict();
      } else {
        var previous = retained.get(p);
        if (previous == null) throw missing();
        if (!userSelection
            && policy != null
            && !previous.path("identity").equals(s.path("identity"))) resource = ref(owner, v);
        else {
          if (!previous.path("identity").equals(s.path("identity"))) throw missing();
          resource = previous.deepCopy();
        }
      }
      CatalogStatePolicy.dispatch(
          resource,
          reserve(instance, p),
          CatalogStatePolicy.stateForAction(s.path("action").asString()));
      if (enabling)
        authorizeRevocationFallback(
            owner,
            instance,
            priorCloudResource(instance, snapshot.owner(), p, retained.get(p)),
            resource,
            policy);
      retained.put(p, resource);
    }
    if (retained.size() > 128) throw conflict();
    for (var entry : retained.entrySet()) {
      var resource = entry.getValue();
      var policy = policies.get(entry.getKey());
      if (manual || selected.contains(entry.getKey()))
        resource.put(
            "installationMode",
            policy == null
                    || policy.mode().equals("required")
                        && CatalogStatePolicy.desired(resource).equals("REMOVED")
                ? "optional"
                : policy.mode());
      var persisted = cloudRow(instance, entry.getKey());
      boolean changed = selected.contains(entry.getKey());
      if (!changed && persisted != null && persisted.get("collected_generation") != null) continue;
      UUID grant = UuidV7.next();
      grants.put(grant, resource.path("identity"));
      resource.put(
          "manifestDownloadPath", "/internal/resource/v1/catalog/downloads/" + grant + "/manifest");
      for (var artifact : resource.path("artifacts"))
        ((ObjectNode) artifact)
            .put(
                "downloadPath",
                "/internal/resource/v1/catalog/downloads/"
                    + grant
                    + "/artifacts/"
                    + artifact.path("artifactId").asString());
      CatalogStatePolicy.dispatch(
          resource,
          resource.path("installationRevision").asLong(),
          CatalogStatePolicy.desired(resource));
      resources.add(resource);
    }
    resolution.set("revocations", legacy.revocations());
    var doc =
        JSON.createObjectNode()
            .put("distributionId", id.toString())
            .put("instanceId", instance.toString())
            .put("ownerId", snapshot.owner().toString())
            .put("selectionRevision", revision)
            .put("generation", Math.max(1, snapshot.generation() + 1))
            .put("state", "applying")
            .put("reportSource", "node");
    doc.set("selections", body.path("selections"));
    doc.putArray("reports");
    db.update(
        "UPDATE resource.catalog_distribution SET lifecycle='superseded',next_reconcile_at=NULL WHERE tenant_id=:tenant AND instance_id=:instance AND lifecycle='pending'",
        db.args("instance", instance));
    db.update(
        "INSERT INTO resource.catalog_distribution(id,tenant_id,actor_id,instance_id,owner_id,node_id,selection_revision,fingerprint,document,resolution,next_reconcile_at) VALUES(:id,:tenant,:actor,:instance,:owner,:node,:rev,:fp,CAST(:doc AS jsonb),CAST(:resolution AS jsonb),:due)",
        db.args(
            "id",
            id,
            "actor",
            r.account(),
            "instance",
            instance,
            "owner",
            snapshot.owner(),
            "node",
            snapshot.node(),
            "rev",
            revision,
            "fp",
            ResourceOperations.hash(ResourceSigning.canonical(body)),
            "doc",
            doc.toString(),
            "resolution",
            resolution.toString(),
            "due",
            Timestamp.from(clock.instant())));
    for (var grant : grants.entrySet())
      db.update(
          "INSERT INTO resource.catalog_node_grant(id,tenant_id,distribution_id,package_id,version_id) VALUES(:id,:tenant,:d,:p,:v)",
          db.args(
              "id",
              grant.getKey(),
              "d",
              id,
              "p",
              uuid(grant.getValue(), "packageId"),
              "v",
              uuid(grant.getValue(), "versionId")));
    var event =
        JSON.createObjectNode()
            .put("distributionId", id.toString())
            .put("instanceId", instance.toString())
            .put("ownerId", snapshot.owner().toString())
            .put("selectionRevision", revision);
    event.set("selections", body.path("selections"));
    events.publish("resource.catalog_distribution_requested", instance.toString(), event);
    return doc;
  }

  private ObjectNode distributionView(ResourceAccess.Reader r, Map<String, Object> row) {
    db.lock("catalog-distribution/" + row.get("instance_id"));
    row =
        db.row(
            "SELECT * FROM resource.catalog_distribution WHERE tenant_id=:tenant AND id=:id",
            db.args("id", row.get("id")));
    var doc = (ObjectNode) json(row, "document");
    var snapshot = workspace().snapshot(r.tenant(), (UUID) row.get("instance_id"));
    if (!snapshot.owner().equals(row.get("owner_id"))) throw missing();
    synchronize(snapshot);
    if (snapshot.selectionRevision() != number(row, "selection_revision")
            && row.get("lifecycle").equals("superseded")
        || snapshot.selectionRevision() > number(row, "selection_revision")) {
      doc.put("state", "superseded");
      return doc;
    }
    if (snapshot.selectionRevision() == number(row, "selection_revision")) {
      doc.put("generation", Math.max(1, snapshot.generation()));
      var reports = doc.putArray("reports");
      boolean applied = snapshot.ready() && snapshot.observedGeneration() == snapshot.generation();
      var successes = new HashSet<String>();
      for (var s : doc.path("selections")) {
        var identity = CatalogProtocol.identity(s.path("identity"));
        var expected =
            snapshot.resources().stream().filter(x -> x.getIdentity().equals(identity)).toList();
        var durable =
            cloudRow((UUID) row.get("instance_id"), uuid(s.path("identity"), "packageId"));
        if (expected.size() != 1
            || durable == null
            || expected.getFirst().getInstallationRevision() != number(durable, "revision")
            || number(durable, "selection_revision") != snapshot.selectionRevision()) {
          // A collected tombstone is complete only after a verified later-generation refresh.
          if (durable != null
              && durable.get("collected_generation") != null
              && snapshot.generation() >= number(durable, "collected_generation")
              && CatalogStatePolicy.desired(json(durable, "resource")).equals("REMOVED")) {
            successes.add("removed");
            continue;
          }
          applied = false;
          continue;
        }
        var resource = expected.getFirst();
        if (!CatalogStatePolicy.desired(resource)
            .equals(CatalogStatePolicy.desired(json(durable, "resource")))) {
          applied = false;
          continue;
        }
        var report =
            snapshot.reports().stream()
                .filter(
                    x ->
                        CatalogStatePolicy.acknowledged(
                            resource,
                            snapshot.selectionRevision(),
                            snapshot.generation(),
                            x,
                            "node"))
                .findFirst();
        if (report.isEmpty()) {
          applied = false;
          continue;
        }
        var x = report.get();
        reports.add(nodeReport(x, s.path("identity")));
        successes.add(x.getState());
      }
      doc.put(
          "state",
          applied ? (successes.size() == 1 ? successes.iterator().next() : "applied") : "applying");
    }
    return doc;
  }

  private ObjectNode nodeReport(UnifiedInstallationReport report, JsonNode identity) {
    var result =
        JSON.createObjectNode()
            .put("clientId", report.getClientId())
            .put("installationRevision", report.getInstallationRevision())
            .put("selectionRevision", report.getSelectionRevision())
            .put("generation", report.getGeneration())
            .put("observedGeneration", report.getObservedGeneration())
            .put("state", report.getState())
            .put("reportSource", "node")
            .put("observedAt", report.getObservedAt());
    result.set("identity", identity);
    if (!report.getErrorCode().isEmpty()) result.put("errorCode", report.getErrorCode());
    return result;
  }

  public JsonNode distributions(
      AurigaPrincipal actor, UUID instance, String kind, int limit, String cursor) {
    var r = access.administrator(actor, "resource.distributions.manage");
    return page(
        r,
        "distributions/" + instance + "/" + kind,
        limit,
        cursor,
        "catalog_distribution",
        instance == null ? "" : " AND instance_id=:instance",
        db.args("instance", instance),
        kind,
        true);
  }

  public JsonNode distribution(AurigaPrincipal actor, UUID id) {
    var r = access.administrator(actor, "resource.distributions.manage");
    return tx.write(
        () ->
            distributionView(
                r,
                db.row(
                    "SELECT * FROM resource.catalog_distribution WHERE tenant_id=:tenant AND id=:id",
                    db.args("id", id))));
  }

  @Override
  public ResolveUnifiedResourcesResponse resolve(ResolveUnifiedResourcesRequest request) {
    var result =
        request.getSynchronizeAssignments()
            ? reconcileAssignments(request)
            : resolve(request, null);
    // Report a terminal rejection after the transaction commits the supersession.
    if (result == null) throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
    return result;
  }

  private void supersedeMarket(Map<String, Object> row) {
    db.update(
        "UPDATE resource.catalog_distribution SET lifecycle='superseded',next_reconcile_at=NULL WHERE tenant_id=:tenant AND id=:id AND lifecycle='pending'",
        db.args("id", row.get("id")));
  }

  private ResolveUnifiedResourcesResponse resolve(
      ResolveUnifiedResourcesRequest request, UnifiedResourceWorkspace.Snapshot actual) {
    UUID tenant = TenantContext.require();
    if (!tenant.toString().equals(request.getTenantId())) throw missing();
    return tx.write(
        () -> {
          db.lock("catalog-assignments");
          db.lock("catalog-distribution/" + request.getInstanceId());
          var row =
              db.row(
                  "SELECT * FROM resource.catalog_distribution WHERE tenant_id=:tenant AND instance_id=:instance AND selection_revision=:rev",
                  db.args(
                      "instance",
                      UUID.fromString(request.getInstanceId()),
                      "rev",
                      request.getSelectionRevision()));
          if (!row.get("owner_id").toString().equals(request.getOwnerId())) throw missing();
          boolean market = !marketIntent(row).isMissingNode();
          if (!market && !row.get("node_id").toString().equals(request.getNodeId()))
            throw missing();
          var selections = json(row, "document").path("selections");
          var expected = new ArrayList<UnifiedSelection>();
          selections.forEach(s -> expected.add(CatalogProtocol.selection(s)));
          if (!expected.equals(request.getSelectionsList())) throw conflict();
          var snapshot =
              actual == null ? workspace().snapshot(tenant, (UUID) row.get("instance_id")) : actual;
          if (!snapshot.owner().equals(row.get("owner_id")) || snapshot.node() == null)
            throw conflict();
          if (market && !snapshot.node().toString().equals(request.getNodeId())) throw missing();
          boolean uncommittedMarket =
              market && snapshot.selectionRevision() != request.getSelectionRevision();
          if (uncommittedMarket && row.get("lifecycle").equals("superseded")) return null;
          var owner =
              uncommittedMarket && row.get("lifecycle").equals("pending")
                  ? access.targetForPendingMarket(tenant, snapshot.owner())
                  : access.target(tenant, snapshot.owner());
          if (uncommittedMarket && (owner == null || !marketCurrent(row, snapshot, owner))) {
            supersedeMarket(row);
            return null;
          }
          if (!Objects.equals(snapshot.node(), row.get("node_id"))
              || snapshot.selectionRevision() > request.getSelectionRevision()) throw conflict();
          synchronize(snapshot);
          if (snapshot.selectionRevision() != request.getSelectionRevision()
              && row.get("lifecycle").equals("superseded")) throw conflict();
          var resolution = hydrateExpectations(row);
          var out =
              ResolveUnifiedResourcesResponse.newBuilder()
                  .setSelectionRevision(request.getSelectionRevision())
                  .setAllowPersonalPlugins(owner.personalPlugins())
                  .setRevocations(ResourceProtocol.revocations(legacy.revocations()));
          var refreshed = JSON.createArrayNode();
          for (var resource : resolution.path("resources")) {
            boolean enabling = CatalogStatePolicy.desired(resource).equals("ENABLED");
            // Trusted remove/disable intents need no download authority after access is withdrawn.
            Map<String, Object> version = null;
            if (enabling) {
              try {
                version = admit(owner, resource.path("identity"), false);
              } catch (AurigaException failure) {
                if (!failure.errorCode().equals(CommonErrors.NOT_FOUND)) throw failure;
              }
            }
            var current = (ObjectNode) resource.deepCopy();
            var pack =
                enabling && version != null
                    ? catalog.pkg(owner, uuid(resource.path("identity"), "packageId"), false)
                    : null;
            if (enabling
                && (version == null
                    || !version.get("state").equals("published")
                    || !Boolean.TRUE.equals(pack.get("enabled"))
                    || catalog.revoked(version))) {
              CatalogStatePolicy.dispatch(
                  current,
                  reserve(
                      (UUID) row.get("instance_id"), uuid(resource.path("identity"), "packageId")),
                  "DISABLED");
              current.put("installationMode", "optional");
              enabling = false;
            }
            if (enabling) {
              try {
                refreshDowngrade(current);
              } catch (AurigaException failure) {
                if (!failure.errorCode().equals(CommonErrors.UNAVAILABLE)) throw failure;
                assignmentFailed(
                    owner,
                    (UUID) row.get("instance_id"),
                    uuid(resource.path("identity"), "packageId"),
                    "instance",
                    failure);
                out.addResources(CatalogProtocol.ref(current));
                refreshed.add(current);
                continue;
              }
            }
            if (enabling
                && Instant.parse(current.path("lease").path("expiresAt").asString())
                    .isBefore(clock.instant().plusSeconds(300))) {
              ObjectNode renewal;
              try {
                renewal = ref(owner, version);
              } catch (AurigaException failure) {
                if (!failure.errorCode().equals(CommonErrors.UNAVAILABLE)) throw failure;
                assignmentFailed(
                    owner,
                    (UUID) row.get("instance_id"),
                    uuid(resource.path("identity"), "packageId"),
                    "instance",
                    failure);
                out.addResources(CatalogProtocol.ref(current));
                refreshed.add(current);
                continue;
              }
              if (renewal.path("releaseSequence").asLong()
                  != current.path("releaseSequence").asLong()) throw conflict();
              current.set("envelope", renewal.path("envelope"));
              current.set("lease", renewal.path("lease"));
            }
            CatalogStatePolicy.dispatch(
                current,
                current.path("installationRevision").asLong(),
                CatalogStatePolicy.desired(current));
            out.addResources(CatalogProtocol.ref(current));
            refreshed.add(current);
          }
          var saved = (ObjectNode) resolution.deepCopy();
          saved.set("resources", refreshed);
          saved.set("revocations", legacy.revocations());
          db.update(
              "UPDATE resource.catalog_distribution SET resolution=CAST(:resolution AS jsonb) WHERE tenant_id=:tenant AND id=:id",
              db.args("id", row.get("id"), "resolution", saved.toString()));
          return out.build();
        });
  }

  private ObjectNode hydrateExpectations(Map<String, Object> row) {
    var resolution =
        (ObjectNode)
            json(
                db.row(
                    "SELECT resolution FROM resource.catalog_distribution WHERE tenant_id=:tenant AND id=:id",
                    db.args("id", row.get("id"))),
                "resolution");
    for (var item : resolution.path("resources")) {
      var resource = (ObjectNode) item;
      UUID pkg = uuid(resource.path("identity"), "packageId");
      if (!resource.has("installationRevision")
          || resource.path("installationRevision").asLong() == 0) {
        var persisted = cloudRow((UUID) row.get("instance_id"), pkg);
        long revision =
            persisted != null
                    && number(persisted, "selection_revision") == number(row, "selection_revision")
                    && json(persisted, "resource")
                        .path("identity")
                        .equals(resource.path("identity"))
                ? number(persisted, "revision")
                : reserve((UUID) row.get("instance_id"), pkg);
        String desired = CatalogStatePolicy.desired(resource);
        for (var selection : json(row, "document").path("selections"))
          if (selection.path("identity").equals(resource.path("identity")))
            desired = CatalogStatePolicy.stateForAction(selection.path("action").asString());
        CatalogStatePolicy.dispatch(resource, revision, desired);
      }
      CatalogStatePolicy.dispatch(
          resource,
          resource.path("installationRevision").asLong(),
          CatalogStatePolicy.desired(resource));
    }
    db.update(
        "UPDATE resource.catalog_distribution SET resolution=CAST(:resolution AS jsonb) WHERE tenant_id=:tenant AND id=:id",
        db.args("id", row.get("id"), "resolution", resolution.toString()));
    return resolution;
  }

  /**
   * Publish a new generation only after exact, trusted removed acknowledgements. Retain CAS rows.
   */
  private boolean collectTombstones(
      Map<String, Object> row, UnifiedResourceWorkspace.Snapshot snapshot) {
    if (!snapshot.ready() || snapshot.observedGeneration() != snapshot.generation()) return false;
    UUID instance = (UUID) row.get("instance_id");
    var resolution = hydrateExpectations(row);
    var removed = new LinkedHashMap<UUID, Long>();
    var remaining = JSON.createArrayNode();
    for (var resource : resolution.path("resources")) {
      UUID pkg = uuid(resource.path("identity"), "packageId");
      boolean collect = false;
      if (CatalogStatePolicy.desired(resource).equals("REMOVED")) {
        var expected =
            snapshot.resources().stream()
                .filter(
                    x ->
                        x.getIdentity().equals(CatalogProtocol.identity(resource.path("identity")))
                            && x.getInstallationRevision()
                                == resource.path("installationRevision").asLong()
                            && CatalogStatePolicy.desired(x).equals("REMOVED"))
                .toList();
        if (expected.size() == 1)
          collect =
              snapshot.reports().stream()
                  .anyMatch(
                      report ->
                          CatalogStatePolicy.acknowledged(
                              expected.getFirst(),
                              snapshot.selectionRevision(),
                              snapshot.generation(),
                              report,
                              "node"));
      }
      if (collect) removed.put(pkg, resource.path("installationRevision").asLong());
      else remaining.add(resource);
    }
    if (removed.isEmpty()) return false;
    var next =
        ResolveUnifiedResourcesResponse.newBuilder()
            .setSelectionRevision(snapshot.selectionRevision())
            .setRevocations(ResourceProtocol.revocations(legacy.revocations()));
    remaining.forEach(resource -> next.addResources(CatalogProtocol.ref(resource)));
    var observed =
        workspace()
            .refresh(
                TenantContext.require(),
                instance,
                snapshot.owner(),
                snapshot.selectionRevision(),
                next.build());
    if (observed == null
        || !observed.instance().equals(instance)
        || !observed.owner().equals(snapshot.owner())
        || !Objects.equals(observed.node(), snapshot.node())
        || observed.selectionRevision() != snapshot.selectionRevision()
        || observed.generation() != snapshot.generation() + 1) throw CatalogStatePolicy.conflict();
    if (observed.resources().size() != next.getResourcesCount()
        || !new HashSet<>(observed.resources()).equals(new HashSet<>(next.getResourcesList())))
      throw CatalogStatePolicy.conflict();
    for (var entry : removed.entrySet()) {
      if (observed.resources().stream()
          .anyMatch(
              resource -> resource.getIdentity().getPackageId().equals(entry.getKey().toString())))
        throw CatalogStatePolicy.conflict();
      var durable = cloudRow(instance, entry.getKey());
      if (durable == null
          || number(durable, "revision") != entry.getValue()
          || number(durable, "selection_revision") != snapshot.selectionRevision()
          || !CatalogStatePolicy.desired(json(durable, "resource")).equals("REMOVED"))
        throw CatalogStatePolicy.conflict();
      db.update(
          "UPDATE resource.catalog_instance_installation SET collected_generation=:generation,market_installed=false WHERE tenant_id=:tenant AND instance_id=:instance AND package_id=:pkg AND revision=:revision AND selection_revision=:selection",
          db.args(
              "generation",
              observed.generation(),
              "instance",
              instance,
              "pkg",
              entry.getKey(),
              "revision",
              entry.getValue(),
              "selection",
              snapshot.selectionRevision()));
    }
    resolution.set("resources", remaining);
    db.update(
        "UPDATE resource.catalog_distribution SET resolution=CAST(:resolution AS jsonb) WHERE tenant_id=:tenant AND id=:id",
        db.args("id", row.get("id"), "resolution", resolution.toString()));
    return true;
  }

  public InputStream nodeDownload(UUID tenant, UUID node, UUID id, String artifact, boolean range) {
    if (range) throw invalid();
    return TenantContext.call(
        tenant,
        () ->
            tx.write(
                () -> {
                  var grant =
                      db.row(
                          "SELECT * FROM resource.catalog_node_grant WHERE tenant_id=:tenant AND id=:id",
                          db.args("id", id));
                  var row =
                      db.row(
                          "SELECT * FROM resource.catalog_distribution WHERE tenant_id=:tenant AND id=:id",
                          db.args("id", grant.get("distribution_id")));
                  if (!node.equals(row.get("node_id"))) throw missing();
                  var snapshot = workspace().snapshot(tenant, (UUID) row.get("instance_id"));
                  if (!snapshot.owner().equals(row.get("owner_id"))
                      || !node.equals(snapshot.node())
                      || snapshot.selectionRevision() != number(row, "selection_revision"))
                    throw missing();
                  JsonNode resource = null;
                  for (var item : json(row, "resolution").path("resources"))
                    if (item.path("identity")
                        .path("packageId")
                        .asString()
                        .equals(grant.get("package_id").toString())) resource = item;
                  if (resource == null
                      || !resource
                          .path("identity")
                          .path("versionId")
                          .asString()
                          .equals(grant.get("version_id").toString())
                      || !CatalogStatePolicy.desired(resource).equals("ENABLED")
                      || !clock
                          .instant()
                          .isBefore(
                              Instant.parse(resource.path("lease").path("expiresAt").asString())))
                    throw missing();
                  var owner = access.target(tenant, (UUID) row.get("owner_id"));
                  var v = admit(owner, resource.path("identity"), true);
                  if (artifact == null)
                    return new java.io.ByteArrayInputStream((byte[]) v.get("manifest_bytes"));
                  // Uses the same authorized immutable object selection as member download, without
                  // impersonation.
                  return catalog.nodeArtifact(owner, v, artifact);
                }));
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

  @org.springframework.scheduling.annotation.Scheduled(
      fixedDelayString = "${auriga.resource.catalog-reconcile-ms:5000}")
  public void reconcile() {
    var directory = tenants.get();
    if (directory == null || workspace.get() == null) return;
    for (UUID tenant : directory.tenants())
      try {
        TenantContext.run(
            tenant,
            () -> {
              var pending =
                  tx.read(
                      () ->
                          db.rows(
                              "SELECT * FROM resource.catalog_revocation_delivery WHERE tenant_id=:tenant AND completed_revision<revision AND next_reconcile_at<=:now ORDER BY next_reconcile_at,id LIMIT 100",
                              db.args("now", Timestamp.from(clock.instant()))));
              for (var row : pending)
                try {
                  tx.write(
                      () -> {
                        db.lock("catalog-revoke/" + row.get("instance_id"));
                        var list = legacy.revocations();
                        workspace()
                            .revoke(
                                tenant,
                                (UUID) row.get("instance_id"),
                                ResourceProtocol.revocations(list));
                        db.update(
                            "UPDATE resource.catalog_revocation_delivery SET completed_revision=:rev WHERE tenant_id=:tenant AND id=:id AND revision<=:rev",
                            db.args("id", row.get("id"), "rev", list.path("revision").asLong()));
                        return true;
                      });
                } catch (RuntimeException e) {
                  retry();
                  tx.write(
                      () ->
                          db.update(
                              "UPDATE resource.catalog_revocation_delivery SET next_reconcile_at=:due WHERE tenant_id=:tenant AND id=:id AND completed_revision<revision",
                              db.args(
                                  "id",
                                  row.get("id"),
                                  "due",
                                  Timestamp.from(clock.instant().plusSeconds(5)))));
                }
              var active =
                  tx.read(
                      () ->
                          db.rows(
                              "SELECT * FROM resource.catalog_distribution WHERE tenant_id=:tenant AND lifecycle IN ('active','pending') AND next_reconcile_at<=:now ORDER BY next_reconcile_at,id LIMIT 100",
                              db.args("now", Timestamp.from(clock.instant()))));
              var instances = new HashSet<UUID>();
              for (var queued : active) {
                if (!instances.add((UUID) queued.get("instance_id"))) continue;
                try {
                  tx.write(
                      () -> {
                        UUID instance = (UUID) queued.get("instance_id");
                        db.lock("catalog-assignments");
                        db.lock("catalog-distribution/" + instance);
                        var snapshot = workspace().snapshot(tenant, instance);
                        synchronize(snapshot);
                        var current =
                            db.rows(
                                "SELECT * FROM resource.catalog_distribution WHERE tenant_id=:tenant AND instance_id=:instance AND selection_revision=:selection",
                                db.args(
                                    "instance",
                                    instance,
                                    "selection",
                                    snapshot.selectionRevision()));
                        if (current.isEmpty()) {
                          defer(instance);
                          return false;
                        }
                        var row = current.getFirst();
                        if (snapshot.selectionRevision() != number(row, "selection_revision")
                            || !snapshot.owner().equals(row.get("owner_id"))
                            || !Objects.equals(snapshot.node(), row.get("node_id"))) return false;
                        if (collectTombstones(row, snapshot)) {
                          defer(instance);
                          return true;
                        }
                        var request =
                            ResolveUnifiedResourcesRequest.newBuilder()
                                .setTenantId(tenant.toString())
                                .setOwnerId(row.get("owner_id").toString())
                                .setInstanceId(instance.toString())
                                .setNodeId(row.get("node_id").toString())
                                .setSelectionRevision(number(row, "selection_revision"));
                        json(row, "document")
                            .path("selections")
                            .forEach(
                                selection ->
                                    request.addSelections(CatalogProtocol.selection(selection)));
                        var resolution = resolve(request.build(), snapshot);
                        if (resolution.getResourcesCount() != snapshot.resources().size()
                            || !new HashSet<>(resolution.getResourcesList())
                                .equals(new HashSet<>(snapshot.resources()))) {
                          workspace()
                              .refresh(
                                  tenant,
                                  instance,
                                  snapshot.owner(),
                                  snapshot.selectionRevision(),
                                  resolution);
                          defer(instance);
                        } else schedule(row, snapshot, resolution);
                        return true;
                      });
                } catch (RuntimeException e) {
                  retry();
                  tx.write(
                      () -> {
                        db.lock("catalog-distribution/" + queued.get("instance_id"));
                        defer((UUID) queued.get("instance_id"));
                        return true;
                      });
                }
              }
            });
      } catch (RuntimeException e) {
        retry();
      }
  }

  private void defer(UUID instance) {
    db.update(
        "UPDATE resource.catalog_distribution SET next_reconcile_at=:due WHERE tenant_id=:tenant AND instance_id=:instance AND lifecycle IN ('active','pending')",
        db.args("instance", instance, "due", Timestamp.from(clock.instant().plusSeconds(5))));
  }

  private void schedule(
      Map<String, Object> row,
      UnifiedResourceWorkspace.Snapshot snapshot,
      ResolveUnifiedResourcesResponse resolution) {
    Instant due = null;
    for (var resource : resolution.getResourcesList()) {
      if (resource.getIdentity().getKind().equals("plugin"))
        snapshot.reports().stream()
            .filter(report -> Set.of("applied", "disabled", "removed").contains(report.getState()))
            .filter(report -> CatalogStatePolicy.currentNodeReport(resource, snapshot, report))
            .findFirst()
            .ifPresent(
                report ->
                    db.update(
                        "UPDATE resource.catalog_instance_installation SET market_installed=:installed"
                            + " WHERE tenant_id=:tenant AND instance_id=:instance AND package_id=:pkg"
                            + " AND revision=:revision AND selection_revision=:selection"
                            + " AND market_installed IS DISTINCT FROM :installed",
                        db.args(
                            "installed",
                            !report.getState().equals("removed"),
                            "instance",
                            snapshot.instance(),
                            "pkg",
                            UUID.fromString(resource.getIdentity().getPackageId()),
                            "revision",
                            report.getInstallationRevision(),
                            "selection",
                            report.getSelectionRevision())));
      if (CatalogStatePolicy.desired(resource).equals("ENABLED")) {
        Instant lease = Instant.parse(resource.getLease().getExpiresAt()).minusSeconds(300);
        if (due == null || lease.isBefore(due)) due = lease;
      }
      if (CatalogStatePolicy.desired(resource).equals("REMOVED")
          || snapshot.reports().stream()
              .noneMatch(
                  report ->
                      CatalogStatePolicy.acknowledged(
                          resource,
                          snapshot.selectionRevision(),
                          snapshot.generation(),
                          report,
                          "node"))) due = clock.instant().plusSeconds(5);
    }
    if (!snapshot.ready() || snapshot.generation() != snapshot.observedGeneration())
      due = clock.instant().plusSeconds(5);
    if (due != null && !due.isAfter(clock.instant())) due = clock.instant().plusSeconds(5);
    db.update(
        "UPDATE resource.catalog_distribution SET next_reconcile_at=:due WHERE tenant_id=:tenant AND id=:id",
        db.args("id", row.get("id"), "due", due == null ? null : Timestamp.from(due)));
    db.update(
        "UPDATE resource.catalog_distribution SET next_reconcile_at=:due WHERE tenant_id=:tenant AND instance_id=:instance AND lifecycle='pending'",
        db.args(
            "instance",
            row.get("instance_id"),
            "due",
            Timestamp.from(clock.instant().plusSeconds(5))));
  }

  private static void retry() {
    org.slf4j.LoggerFactory.getLogger(CatalogDelivery.class)
        .warn("Catalog reconciliation will retry");
  }
}
