package auriga.resource.app;

import static auriga.resource.persistence.ResourceWorkflowStore.json;
import static auriga.resource.persistence.ResourceWorkflowStore.number;
import static auriga.resource.web.ResourceBody.*;

import auriga.common.error.*;
import auriga.common.persistence.UuidV7;
import auriga.common.security.AurigaPrincipal;
import auriga.resource.persistence.*;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Opt-in desktop rules. Authorization is evaluated separately for each effective member. */
public final class DesktopAssignments {
  public static final String MANAGE = "resource.distributions.manage";
  private final ResourceStore tx;
  private final ResourceWorkflowStore db;
  private final ResourceAccess access;
  private final CatalogWorkflow catalog;
  private final ResourceCursor cursors;
  private final Clock clock;
  private final CatalogDelivery delivery;

  DesktopAssignments(
      ResourceStore tx,
      ResourceWorkflowStore db,
      ResourceAccess access,
      CatalogWorkflow catalog,
      ResourceCursor cursors,
      Clock clock,
      CatalogDelivery delivery) {
    this.tx = tx;
    this.db = db;
    this.access = access;
    this.catalog = catalog;
    this.cursors = cursors;
    this.clock = clock;
    this.delivery = delivery;
  }

  private static AurigaException missing() {
    return new AurigaException(CommonErrors.NOT_FOUND);
  }

  private static AurigaException conflict() {
    return new AurigaException(CommonErrors.CONFLICT);
  }

  private static ObjectNode view(Map<String, Object> row) {
    var n =
        JSON.createObjectNode()
            .put("id", row.get("id").toString())
            .put("packageId", row.get("package_id").toString())
            .put("scope", row.get("scope").toString())
            .put("targetId", row.get("target_id").toString())
            .put("versionPolicy", row.get("version_policy").toString())
            .put("installationMode", row.get("installation_mode").toString())
            .put("revision", number(row, "revision"))
            .put("active", (Boolean) row.get("active"));
    if (row.get("version_id") != null) n.put("versionId", row.get("version_id").toString());
    return n;
  }

  private void validateRule(ResourceAccess.Reader r, JsonNode body, boolean lock) {
    UUID p = uuid(body, "packageId"), target = uuid(body, "targetId");
    // Callers have already checked live tenant distribution privileges. Content ACLs
    // must not stop a governor who left the original group from managing its rules.
    var pack =
        db.row(
            "SELECT * FROM resource.catalog_package WHERE tenant_id=:tenant AND id=:p"
                + (lock ? " FOR UPDATE" : ""),
            db.args("p", p));
    if (!"plugin".equals(pack.get("kind"))
        || !Boolean.TRUE.equals(pack.get("enabled"))
        || Boolean.TRUE.equals(pack.get("archived"))) throw missing();
    if (body.has("versionId") != body.path("versionPolicy").asString().equals("fixed"))
      throw invalid();
    if (body.has("versionId")) {
      var v =
          db.row(
              "SELECT * FROM resource.catalog_version WHERE tenant_id=:tenant AND package_id=:p AND id=:v"
                  + (lock ? " FOR UPDATE" : ""),
              db.args("p", p, "v", uuid(body, "versionId")));
      if (!"published".equals(v.get("state"))
          || catalog.revoked(v)
          || v.get("cleanup_state") != null) throw missing();
    }
    switch (body.path("scope").asString()) {
      case "tenant" -> {
        if (!target.equals(r.tenant())) throw missing();
      }
      case "group" -> {
        if (!access.groupExists(r.tenant(), target)) throw missing();
      }
      case "member" -> access.assignmentSubject(r.tenant(), target);
      default -> throw invalid();
    }
  }

  private ResourceAccess.Reader previewTarget(UUID tenant, UUID account) {
    return access.desktopTarget(tenant, account);
  }

  private boolean overlaps(UUID tenant, String scope, UUID target, Map<String, Object> other) {
    var otherScope = other.get("scope").toString();
    var otherTarget = (UUID) other.get("target_id");
    if ("tenant".equals(scope) || "tenant".equals(otherScope)) return true;
    if (scope.equals(otherScope) && target.equals(otherTarget)) return true;
    if ("group".equals(scope))
      return access.overlapsGroup(tenant, target, otherTarget, "group".equals(otherScope));
    return "group".equals(otherScope) && access.overlapsGroup(tenant, otherTarget, target, false);
  }

  public JsonNode create(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    delivery.validate("UnifiedDesktopAssignmentInput", body);
    access.administrator(actor, MANAGE);
    ResourceOperations.match(etag, 0);
    return catalog.mutate(
        actor,
        MANAGE,
        true,
        "desktop-assignment",
        key,
        etag,
        body,
        r -> {
          db.lock("catalog-assignments");
          validateRule(r, body, true);
        },
        r -> {
          var id = UuidV7.next();
          var p = uuid(body, "packageId");
          var scope = text(body, "scope", 16);
          var target = uuid(body, "targetId");
          var version = body.has("versionId") ? uuid(body, "versionId") : null;
          var args =
              db.args(
                  "id",
                  id,
                  "p",
                  p,
                  "scope",
                  scope,
                  "target",
                  target,
                  "mode",
                  text(body, "installationMode", 16),
                  "policy",
                  text(body, "versionPolicy", 24),
                  "v",
                  version);
          for (var existing :
              db.rows(
                  """
 SELECT scope,target_id FROM resource.catalog_desktop_assignment
 WHERE tenant_id=:tenant AND package_id=:p AND active
 AND (scope=:scope AND target_id=:target OR version_id IS DISTINCT FROM CAST(:v AS uuid))
 """,
                  args)) if (overlaps(r.tenant(), scope, target, existing)) throw conflict();
          db.update(
              """
 INSERT INTO resource.catalog_desktop_assignment(id,tenant_id,package_id,scope,target_id,installation_mode,version_policy,version_id)
 VALUES(:id,:tenant,:p,:scope,:target,:mode,:policy,:v)
 """,
              args);
          catalog.assignmentRecorded(r, id);
          return body.deepCopy().put("id", id.toString()).put("revision", 1L).put("active", true);
        });
  }

  private Map<String, Object> row(UUID id) {
    return db.row(
        "SELECT * FROM resource.catalog_desktop_assignment WHERE tenant_id=:tenant AND id=:id",
        db.args("id", id));
  }

  public JsonNode remove(AurigaPrincipal actor, UUID id, String key, String etag) {
    access.administrator(actor, MANAGE);
    return catalog.mutate(
        actor,
        MANAGE,
        true,
        "desktop-assignment-remove/" + id,
        key,
        etag,
        JSON.createObjectNode().put("id", id.toString()),
        r -> {
          db.lock("catalog-assignments");
          row(id);
        },
        r -> {
          ResourceOperations.match(etag, number(row(id), "revision"));
          if (db.update(
                  "UPDATE resource.catalog_desktop_assignment SET active=false,revision=revision+1 WHERE tenant_id=:tenant AND id=:id AND active",
                  db.args("id", id))
              > 0) catalog.assignmentRecorded(r, id);
          return view(row(id));
        });
  }

  public JsonNode list(AurigaPrincipal actor, int limit, String cursor, String scope, String mode) {
    if (limit < 1
        || limit > 200
        || scope != null && !Set.of("member", "group", "tenant").contains(scope)) throw invalid();
    if (mode != null) CatalogAssignments.strength(mode);
    var r = access.administrator(actor, MANAGE);
    return tx.read(
        () -> {
          var sql =
              " FROM resource.catalog_desktop_assignment a JOIN resource.catalog_package p ON p.tenant_id=a.tenant_id AND p.id=a.package_id WHERE a.tenant_id=:tenant"
                  + (scope == null ? "" : " AND a.scope=:scope")
                  + (mode == null ? "" : " AND a.installation_mode=:mode");
          var args = catalog.args(r, "scope", scope, "mode", mode, "limit", limit + 1);
          var key = "desktop-assignments/" + scope + "/" + mode;
          var pos = cursors.decode(cursor, r, key, limit);
          if (pos == null) {
            var rows = db.rows("SELECT a.id" + sql + " ORDER BY a.id DESC LIMIT 1", args);
            pos =
                cursors.initial(rows.isEmpty() ? new UUID(0, 0) : (UUID) rows.getFirst().get("id"));
          }
          args.put("after", pos.after());
          args.put("ceiling", pos.ceiling());
          var rows =
              db.rows(
                  "SELECT a.*"
                      + sql
                      + " AND a.id>:after AND a.id<=:ceiling ORDER BY a.id LIMIT :limit",
                  args);
          var out =
              JSON.createObjectNode()
                  .put(
                      "total",
                      number(
                          db.row("SELECT count(*) AS n" + sql + " AND a.id<=:ceiling", args), "n"));
          var items = out.putArray("items");
          for (var row : rows.subList(0, Math.min(limit, rows.size()))) items.add(view(row));
          if (rows.size() > limit)
            out.put(
                "nextCursor",
                cursors.encode(
                    r,
                    key,
                    limit,
                    new ResourceCursor.Position(
                        (UUID) rows.get(limit - 1).get("id"), pos.ceiling(), pos.expires())));
          return out;
        });
  }

  private Map<UUID, List<ObjectNode>> rules(ResourceAccess.Reader r, UUID filter) {
    var rows =
        db.rows(
            """
 SELECT * FROM resource.catalog_desktop_assignment
 WHERE tenant_id=:tenant AND active
 AND (scope='tenant' OR (scope='member' AND target_id=:owner)
 OR (scope='group' AND target_id=ANY(CAST(:groups AS uuid[]))))
 """
                + (filter == null ? "" : " AND package_id=:p")
                + " ORDER BY package_id,id",
            catalog.args(r, "owner", r.account(), "p", filter));
    var grouped = new LinkedHashMap<UUID, List<ObjectNode>>();
    for (var row : rows)
      grouped.computeIfAbsent((UUID) row.get("package_id"), k -> new ArrayList<>()).add(view(row));
    return grouped;
  }

  private record Policy(String mode, UUID fixed, boolean conflict, String fingerprint) {}

  private Policy policy(List<ObjectNode> rules) {
    String mode = "optional";
    var pins = new HashSet<String>();
    for (var rule : rules) {
      String value = rule.path("installationMode").asString();
      if (CatalogAssignments.strength(value) > CatalogAssignments.strength(mode)) mode = value;
      pins.add(rule.path("versionId").asString(""));
    }
    var pin = pins.size() == 1 ? pins.iterator().next() : "";
    return new Policy(
        mode,
        pin.isBlank() ? null : UUID.fromString(pin),
        pins.size() > 1,
        ResourceOperations.hash(rules.toString()));
  }

  private boolean listed(UUID p) {
    return !db.rows(
            "SELECT p.id FROM resource.catalog_package p WHERE p.tenant_id=:tenant AND p.id=:p AND p.kind='plugin'"
                + CatalogInstallAccess.LISTED,
            db.args("p", p))
        .isEmpty();
  }

  private boolean allowed(ResourceAccess.Reader r, UUID p) {
    return !db.rows(
            "SELECT p.id FROM resource.catalog_package p WHERE p.tenant_id=:tenant AND p.id=:p AND p.kind='plugin' AND p.enabled AND NOT p.archived"
                + catalog.visible(r),
            catalog.args(r, "p", p))
        .isEmpty();
  }

  private Map<String, Object> best(ResourceAccess.Reader r, UUID p, Policy policy, JsonNode env) {
    var rows =
        db.rows(
            """
 SELECT id,package_id,version,digest,manifest,envelope,release_sequence FROM resource.catalog_version
 WHERE tenant_id=:tenant AND package_id=:p AND state='published'
 AND cleanup_state IS NULL AND release_sequence IS NOT NULL
 """
                + (policy.fixed() == null ? "" : " AND id=:v")
                + " ORDER BY release_sequence DESC",
            db.args("p", p, "v", policy.fixed()));
    Map<String, Object> selected = null;
    for (var v : rows) {
      String version = v.get("version").toString();
      if (policy.fixed() == null && DesktopCompatibility.prerelease(version)) continue;
      if (selected != null
          && ResourceSemver.compare(version, selected.get("version").toString()) <= 0) continue;
      if (!DesktopCompatibility.compatible(env, json(v, "manifest")) || catalog.revoked(v))
        continue;
      selected = v;
    }
    return selected;
  }

  private ObjectNode snapshot(Policy policy, JsonNode env, ObjectNode identity, boolean manual) {
    var n =
        JSON.createObjectNode()
            .put("manual", manual)
            .put("rules", policy.fingerprint())
            .put("mode", manual ? "optional" : policy.mode());
    n.set("environment", env);
    n.set("identity", identity);
    return n;
  }

  private UUID cache(ResourceAccess.Reader r, UUID c, UUID p, ObjectNode snapshot) {
    var args =
        db.args(
            "id",
            UuidV7.next(),
            "owner",
            r.account(),
            "c",
            c,
            "p",
            p,
            "manual",
            snapshot.path("manual").asBoolean(),
            "snapshot",
            snapshot.toString(),
            "expires",
            Timestamp.from(clock.instant().plusSeconds(900)),
            "now",
            Timestamp.from(clock.instant()));
    return (UUID)
        db.row(
                """
 INSERT INTO resource.catalog_desktop_resolution AS prev(id,tenant_id,owner_id,client_id,package_id,manual,snapshot,expires_at)
 VALUES(:id,:tenant,:owner,:c,:p,:manual,CAST(:snapshot AS jsonb),:expires)
 ON CONFLICT (tenant_id,owner_id,client_id,package_id,manual) DO UPDATE
 SET id=CASE WHEN prev.snapshot=excluded.snapshot AND prev.expires_at>:now THEN prev.id ELSE excluded.id END,
 snapshot=excluded.snapshot,expires_at=excluded.expires_at RETURNING id
 """,
                args)
            .get("id");
  }

  private Map<String, Object> installation(ResourceAccess.Reader r, UUID c, UUID p) {
    var rows =
        db.rows(
            "SELECT document,revision,desktop_observation,desktop_reported_at FROM resource.catalog_installation WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:c AND package_id=:p",
            db.args("owner", r.account(), "c", c, "p", p));
    return rows.isEmpty() ? Map.of() : rows.getFirst();
  }

  private ObjectNode resolve(
      ResourceAccess.Reader r,
      UUID c,
      UUID p,
      Policy policy,
      JsonNode env,
      Map<String, Object> prior,
      boolean manual,
      boolean persist) {
    var item =
        JSON.createObjectNode()
            .put("packageId", p.toString())
            // The market displays the effective rule. Only the execution snapshot
            // treats a manual selection as optional.
            .put("installationMode", policy.mode())
            .put("installationRevision", prior.isEmpty() ? 0 : number(prior, "revision"));
    if (policy.conflict()) return item.put("status", "conflict");
    if (!persist && !listed(p)) return item.put("status", "blocked");
    if (!manual && !env.path("supportsAutoInstall").asBoolean(true))
      return item.put("status", "unsupported");
    var doc = json(prior, "document");
    if (!manual
        && "default".equals(policy.mode())
        && (Set.of("removed", "disabled").contains(doc.path("state").asString(""))
            || doc.has("resource")
                && !CatalogStatePolicy.desired(doc.path("resource")).equals("ENABLED")))
      return item.put("status", "opted_out");
    var v = best(r, p, policy, env);
    if (v == null) return item.put("status", "incompatible");
    var versionId = (UUID) v.get("id");
    var permissions = catalog.installAccess();
    if (!permissions.allowsVersion(r, p, versionId))
      return permissions.approvalRequired(r, p, versionId, item);
    // Historical rules remain explicit constraints but never start a desktop installation.
    var old = delivery.legacyAssignment(r, p);
    if (old != null
        && !old.mode().equals("optional")
        && !old.identity().path("versionId").asString().equals(v.get("id").toString())
        && number(v, "release_sequence") <= old.sequence()) return item.put("status", "conflict");
    var prev = doc.path("resource");
    var seq = number(v, "release_sequence");
    var identity = delivery.identity(r, v);
    // The authorized target is for comparison only. Never issue an installation
    // plan or relax the signed release sequence when a rule points backwards.
    if (seq < prev.path("releaseSequence").asLong(0)) {
      // Older clients validate the entire batch against a closed status enum.
      if (!env.path("supportsNoDowngrade").asBoolean(false)) return item.put("status", "conflict");
      item.set("identity", identity);
      return item.put("status", "no_downgrade").put("releaseSequence", seq);
    }
    item.put("status", "ready").put("releaseSequence", seq);
    item.set("identity", identity);
    if (persist)
      item.put("planId", cache(r, c, p, snapshot(policy, env, identity, manual)).toString());
    return item;
  }

  public JsonNode plan(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    delivery.validate("UnifiedDesktopPlanInput", body);
    UUID c = uuid(body, "clientId");
    access.requireDesktop(actor, c);
    ResourceOperations.match(etag, 0);
    for (String name : List.of("nodeVersion", "dshVersion"))
      if (!ResourceSemver.valid(text(body, name, 128))) throw invalid();
    boolean manual = body.has("packageIds");
    var env = body.deepCopy();
    env.remove("packageIds");
    return catalog.mutate(
        actor,
        ResourceAccess.READ,
        false,
        "desktop-plan/" + c,
        key,
        etag,
        body,
        r -> access.requireDesktop(actor, c),
        r -> {
          db.update(
              """
 INSERT INTO resource.catalog_desktop_device(tenant_id,owner_id,client_id,environment,last_seen_at)
 VALUES(:tenant,:owner,:c,CAST(:env AS jsonb),:now)
 ON CONFLICT(tenant_id,owner_id,client_id) DO UPDATE SET environment=excluded.environment,last_seen_at=excluded.last_seen_at
 """,
              db.args(
                  "owner",
                  r.account(),
                  "c",
                  c,
                  "env",
                  env.toString(),
                  "now",
                  Timestamp.from(clock.instant())));
          var all = rules(r, null);
          var packages = new LinkedHashSet<UUID>();
          if (manual)
            for (var x : body.path("packageIds")) packages.add(UUID.fromString(x.asString()));
          else packages.addAll(all.keySet());
          var result = JSON.createObjectNode();
          var items = result.putArray("items");
          for (var p : packages) {
            if (!listed(p)) {
              // Do not disclose a package through a rule that did not grant access.
              if (manual)
                items
                    .addObject()
                    .put("packageId", p.toString())
                    .put("status", "blocked")
                    .put("installationMode", "optional")
                    .put("installationRevision", 0);
              continue;
            }
            var policy = policy(all.getOrDefault(p, List.of()));
            items.add(resolve(r, c, p, policy, env, installation(r, c, p), manual, true));
          }
          return result;
        },
        false);
  }

  public JsonNode results(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    delivery.validate("UnifiedDesktopResultsInput", body);
    var c = uuid(body, "clientId");
    var run = uuid(body, "runId");
    access.requireDesktop(actor, c);
    ResourceOperations.match(etag, 0);
    var batch = new TreeMap<UUID, JsonNode>();
    for (var item : body.path("items")) {
      if (Set.of("local_development", "local_newer").contains(item.path("status").asString())) {
        if (!item.path("enabled").isBoolean() || !ResourceSemver.valid(text(item, "version", 128)))
          throw invalid();
      } else if (item.has("enabled")) throw invalid();
      if (batch.put(uuid(item, "packageId"), item) != null) throw invalid();
    }
    return catalog.mutate(
        actor,
        ResourceAccess.READ,
        false,
        "desktop-results/" + c + "/" + run,
        key,
        etag,
        body,
        r -> access.requireDesktop(actor, c),
        r -> {
          db.row(
              "SELECT client_id FROM resource.catalog_desktop_device WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:c",
              db.args("owner", r.account(), "c", c));
          var current = rules(r, null);
          var now = Timestamp.from(clock.instant());
          for (var entry : batch.entrySet()) {
            var p = entry.getKey();
            // A rule can disappear while a batch runs. Do not reject unrelated packages
            // or accept observations for packages outside the device owner's assignments.
            if (!current.containsKey(p) || policy(current.get(p)).mode().equals("optional"))
              continue;
            var item = entry.getValue();
            // Older platforms understand skipped and leave new columns untouched.
            // Bind extra observations to their run so rollback writes cannot revive them.
            var local =
                item.has("enabled")
                    ? JSON.createObjectNode()
                        .put("runId", run.toString())
                        .put("status", item.path("status").asString())
                        .put("enabled", item.path("enabled").asBoolean())
                        .toString()
                    : null;
            db.update(
                """
            INSERT INTO resource.catalog_desktop_result AS prev(tenant_id,owner_id,client_id,package_id,run_id,status,version,local_result,reported_at)
            VALUES(:tenant,:owner,:c,:p,:run,:status,:version,CAST(:local AS jsonb),:now)
            ON CONFLICT(tenant_id,owner_id,client_id,package_id) DO UPDATE
            SET run_id=excluded.run_id,status=excluded.status,version=excluded.version,local_result=excluded.local_result,reported_at=excluded.reported_at
            WHERE prev.run_id<>excluded.run_id AND prev.reported_at<=excluded.reported_at
            """,
                db.args(
                    "owner",
                    r.account(),
                    "c",
                    c,
                    "p",
                    p,
                    "run",
                    run,
                    "status",
                    local == null ? item.path("status").asString() : "skipped",
                    "version",
                    item.has("version") ? item.path("version").asString() : null,
                    "local",
                    local,
                    "now",
                    now));
          }
          return JSON.createObjectNode().put("accepted", true);
        });
  }

  JsonNode selected(
      AurigaPrincipal actor, ResourceAccess.Reader r, UUID c, UUID p, ObjectNode body) {
    access.requireDesktop(actor, c);
    var row =
        db.row(
            """
 SELECT snapshot FROM resource.catalog_desktop_resolution
 WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:c AND package_id=:p AND id=:id AND expires_at>:now
 """,
            db.args(
                "owner",
                r.account(),
                "c",
                c,
                "p",
                p,
                "id",
                uuid(body, "desktopPlanId"),
                "now",
                Timestamp.from(clock.instant())));
    var snapshot = json(row, "snapshot");
    verify(r, c, p, body.path("selection").path("identity"), snapshot);
    return snapshot;
  }

  String currentMode(ResourceAccess.Reader reader, UUID p, Map<String, Object> row) {
    if (row == null || row.get("desktop_snapshot") == null) return "optional";
    var previous = json(row, "desktop_snapshot");
    if (previous.path("manual").asBoolean()) return "optional";
    var policy = policy(rules(reader, p).getOrDefault(p, List.of()));
    return policy.fingerprint().equals(previous.path("rules").asString())
        ? policy.mode()
        : "optional";
  }

  void verifyBound(
      AurigaPrincipal actor, ResourceAccess.Reader r, UUID c, Map<String, Object> row) {
    if (row.get("desktop_snapshot") == null) return;
    access.requireDesktop(actor, c);
    verify(
        r,
        c,
        (UUID) row.get("package_id"),
        json(row, "document").path("resource").path("identity"),
        json(row, "desktop_snapshot"));
  }

  private void verify(
      ResourceAccess.Reader r, UUID c, UUID p, JsonNode identity, JsonNode snapshot) {
    if (!snapshot.path("identity").equals(identity)) throw conflict();
    var policy = policy(rules(r, p).getOrDefault(p, List.of()));
    if (policy.conflict() || !policy.fingerprint().equals(snapshot.path("rules").asString()))
      throw conflict();
    var env =
        json(
            db.row(
                "SELECT environment FROM resource.catalog_desktop_device WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:c",
                db.args("owner", r.account(), "c", c)),
            "environment");
    if (!snapshot.path("environment").equals(env) || !listed(p)) throw conflict();
    var v = best(r, p, policy, env);
    if (v == null
        || !catalog.installAccess().allowsVersion(r, p, (UUID) v.get("id"))
        || !delivery.identity(r, v).equals(identity)) throw conflict();
  }

  public JsonNode preview(AurigaPrincipal actor, ObjectNode body, String key, String etag) {
    delivery.validate("UnifiedDesktopPreviewInput", body);
    ResourceOperations.match(etag, 0);
    access.administrator(actor, MANAGE);
    var rule = (ObjectNode) body.path("rule");
    var p = uuid(rule, "packageId");
    var target = uuid(rule, "targetId");
    var scope = rule.path("scope").asString();
    return catalog.mutate(
        actor,
        MANAGE,
        true,
        "desktop-preview",
        key,
        etag,
        body,
        r -> {
          access.administrator(actor, "org.members.read");
          validateRule(r, rule, false);
        },
        r -> {
          var result = JSON.createObjectNode();
          var items = result.putArray("items");
          for (var member : body.path("memberIds")) {
            var owner = UUID.fromString(member.asString());
            var item = items.addObject().put("memberId", owner.toString());
            var devices = item.putArray("devices");
            ResourceAccess.Reader reader;
            boolean live = true;
            try {
              reader = previewTarget(r.tenant(), owner);
            } catch (AurigaException e) {
              if (!e.errorCode().equals(CommonErrors.FORBIDDEN)
                  && !e.errorCode().equals(CommonErrors.NOT_FOUND)) throw e;
              live = false;
              try {
                reader = access.assignmentSubject(r.tenant(), owner);
              } catch (AurigaException absent) {
                if (!absent.errorCode().equals(CommonErrors.NOT_FOUND)
                    && !absent.errorCode().equals(CommonErrors.FORBIDDEN)) throw absent;
                item.put("status", "blocked");
                continue;
              }
            }
            if (scope.equals("member") && !owner.equals(target)
                || scope.equals("group") && !reader.groups().contains(target)) {
              item.put("status", "outside");
              continue;
            }
            var applicable = new ArrayList<>(rules(reader, p).getOrDefault(p, List.of()));
            applicable.add(rule);
            var policy = policy(applicable);
            var permitted = live && allowed(reader, p);
            item.put("status", policy.conflict() ? "conflict" : !permitted ? "blocked" : "allowed");
            if (!live) continue;
            for (var device :
                db.rows(
                    """
                    SELECT dev.*,res.run_id,res.status,res.version,res.local_result,res.reported_at
                    FROM resource.catalog_desktop_device dev LEFT JOIN resource.catalog_desktop_result res
                      ON res.tenant_id=dev.tenant_id AND res.owner_id=dev.owner_id AND res.client_id=dev.client_id AND res.package_id=:p
                    WHERE dev.tenant_id=:tenant AND dev.owner_id=:owner ORDER BY dev.client_id
                    """,
                    db.args("owner", owner, "p", p))) {
              var c = (UUID) device.get("client_id");
              var prior = installation(reader, c, p);
              var environment = json(device, "environment");
              var decision = resolve(reader, c, p, policy, environment, prior, false, false);
              var d =
                  devices
                      .addObject()
                      .put("clientId", c.toString())
                      .put(
                          "lastSeenAt",
                          ((Timestamp) device.get("last_seen_at")).toInstant().toString())
                      .put("status", decision.path("status").asString());
              if (environment.has("supportsAutoInstall"))
                d.put("supportsAutoInstall", environment.path("supportsAutoInstall").asBoolean());
              if (decision.has("approvalVersionId"))
                d.put("approvalVersionId", decision.path("approvalVersionId").asString());
              if (decision.has("identity"))
                d.put("targetVersion", decision.path("identity").path("version").asString());
              if (device.get("run_id") != null) {
                var last =
                    d.putObject("lastRun")
                        .put("runId", device.get("run_id").toString())
                        .put("status", device.get("status").toString())
                        .put(
                            "reportedAt",
                            ((Timestamp) device.get("reported_at")).toInstant().toString());
                if (device.get("version") != null)
                  last.put("version", device.get("version").toString());
                var local = json(device, "local_result");
                if (last.path("status").asString().equals("skipped")
                    && last.path("runId").equals(local.path("runId"))) {
                  last.put("status", local.path("status").asString());
                  last.put("enabled", local.path("enabled").asBoolean());
                }
              }
              if (prior.get("desktop_observation") != null
                  && prior.get("desktop_reported_at") != null) {
                var report = json(prior, "desktop_observation");
                // Earlier servers persisted workflow failures here as if they were observations.
                if (!Set.of("applied", "disabled", "removed")
                    .contains(report.path("state").asString(""))) continue;
                d.put("state", report.path("state").asString())
                    .put("version", report.path("identity").path("version").asString());
                d.put(
                    "updatedAt",
                    ((Timestamp) prior.get("desktop_reported_at")).toInstant().toString());
              }
            }
          }
          return result;
        },
        false);
  }
}
