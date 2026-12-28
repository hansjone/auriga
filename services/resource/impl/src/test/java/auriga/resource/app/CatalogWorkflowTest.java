package auriga.resource.app;

import static auriga.resource.web.ResourceBody.JSON;
import static auriga.resource.web.ResourceBody.uuid;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.events.*;
import auriga.common.persistence.*;
import auriga.common.security.*;
import auriga.contracts.org.v1.*;
import auriga.resource.api.*;
import auriga.resource.objectstore.*;
import auriga.resource.persistence.*;
import auriga.resource.web.CatalogController;
import auriga.testsupport.PostgresExtension;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.time.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import org.apache.commons.compress.archivers.tar.*;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.HttpHeaders;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Native PostgreSQL, forced RLS, separate migration/runtime roles and real transactional outbox.
 */
@ExtendWith(PostgresExtension.class)
class CatalogWorkflowTest {
  static PostgresExtension.ServiceRoles roles;
  static JdbcTemplate jdbc;
  static ResourceStore tx;
  static ResourceWorkflowStore db;
  static final UUID TENANT = UUID.randomUUID(),
      AUTHOR = UUID.randomUUID(),
      GENERAL = UUID.randomUUID(),
      SECURITY = UUID.randomUUID(),
      PUBLISHER = UUID.randomUUID();
  static final Set<String> PERMS =
      Set.of(
          ResourceAccess.READ,
          ResourceAccess.UPLOAD,
          "resource.versions.submit",
          "resource.versions.review",
          "resource.versions.publish",
          "resource.distributions.manage",
          "org.members.read",
          CatalogReviewPolicy.permission());
  @TempDir Path objects;
  LocalObjectStore store;
  CatalogWorkflow catalog;
  ResourceAccess access;
  private final Set<String> deniedDevices = new HashSet<>();
  private final Set<String> desktops = new HashSet<>();
  private final Set<UUID> withoutRead = new HashSet<>();
  private final Set<UUID> ordinaryAuthors = new HashSet<>();
  // Legacy delivery tests model trusted cloud traffic unless the case explicitly exercises a
  // portal.
  private java.util.function.Predicate<UUID> cloudBinding = client -> client != null;
  AtomicBoolean enabled = new AtomicBoolean(true);
  Set<UUID> security = new HashSet<>();
  Map<UUID, Set<UUID>> groups = new HashMap<>();
  Set<UUID> knownGroups = new HashSet<>();
  Set<UUID> externalMembers = new HashSet<>();
  AtomicBoolean personalAllowed = new AtomicBoolean(true);
  ResourceSigning signing;
  KeyPair releaseKey, revocationKey, downgradeKey;
  java.util.concurrent.atomic.AtomicReference<Instant> now =
      new java.util.concurrent.atomic.AtomicReference<>(Instant.parse("2026-11-13T00:00:00Z"));
  Clock clock =
      new Clock() {
        public ZoneId getZone() {
          return ZoneOffset.UTC;
        }

        public Clock withZone(ZoneId zone) {
          return this;
        }

        public Instant instant() {
          return now.get();
        }
      };

  void advance(long seconds) {
    now.updateAndGet(value -> value.plusSeconds(seconds));
  }

  @BeforeAll
  static void migrate() {
    roles =
        PostgresExtension.serviceRoles(
            CatalogWorkflowTest.class, "catalog_owner", "catalog_runtime", "resource");
    CommonMigrations.migrate(roles.owner().dataSource(), "resource");
    CommonMigrations.serviceFlyway(
            Flyway.configure()
                .dataSource(roles.owner().dataSource())
                .schemas("resource")
                .defaultSchema("resource")
                .locations("classpath:db/resource")
                .load())
        .migrate();
    jdbc = new JdbcTemplate(roles.runtime().dataSource());
    tx = new ResourceStore(jdbc, new TenantTransactionManager(roles.runtime().dataSource()));
    db = new ResourceWorkflowStore(jdbc);
  }

  @BeforeEach
  void setup() throws Exception {
    TenantContext.run(
        TENANT,
        () ->
            tx.write(
                () ->
                    db.update(
                        "UPDATE resource.catalog_assignment SET active=false WHERE tenant_id=:tenant",
                        db.args())));
    store = new LocalObjectStore(objects);
    security.add(SECURITY);
    access =
        new ResourceAccess(
            new ResourceAccessInputs() {
              public Member member(UUID t, UUID a) {
                return Member.newBuilder()
                    .setTenantId(t.toString())
                    .setAccountId(a.toString())
                    .setMemberType(
                        externalMembers.contains(a)
                            ? MemberType.MEMBER_TYPE_EXTERNAL
                            : MemberType.MEMBER_TYPE_MEMBER)
                    .setStatus(MemberStatus.MEMBER_STATUS_ACTIVE)
                    .addAllGroupIds(
                        groups.getOrDefault(a, Set.of()).stream().map(UUID::toString).toList())
                    .build();
              }

              public GetEffectivePermissionsResponse permissions(UUID t, UUID a) {
                var b =
                    GetEffectivePermissionsResponse.newBuilder()
                        .setMemberType(
                            externalMembers.contains(a)
                                ? MemberType.MEMBER_TYPE_EXTERNAL
                                : MemberType.MEMBER_TYPE_MEMBER)
                        .setStatus(MemberStatus.MEMBER_STATUS_ACTIVE);
                for (String p : PERMS)
                  if ((!p.equals(CatalogReviewPolicy.permission()) || security.contains(a))
                      && (!p.equals(ResourceAccess.READ) || !withoutRead.contains(a))
                      && (!ordinaryAuthors.contains(a) || !p.startsWith("resource.versions.")))
                    b.addPermissions(p);
                return b.build();
              }

              public boolean allowPersonalPlugins(UUID t) {
                return personalAllowed.get();
              }

              public boolean overlapsGroup(
                  UUID tenant, UUID group, UUID target, boolean otherGroup) {
                return groups.entrySet().stream()
                    .anyMatch(
                        entry ->
                            entry.getValue().contains(group)
                                && (otherGroup
                                    ? entry.getValue().contains(target)
                                    : target.equals(entry.getKey())));
              }

              @Override
              public boolean groupExists(UUID t, UUID group) {
                return knownGroups.contains(group);
              }
            },
            new auriga.iam.api.DevicePermissionAuthority() {
              public boolean allowed(
                  UUID tenant, String account, String device, String permission) {
                return !deniedDevices.contains(device)
                    && validSession(tenant, account, device, permission);
              }

              private boolean validSession(
                  UUID tenant, String account, String device, String permission) {
                return tenant.equals(TENANT)
                    && (account.equals(GENERAL.toString())
                        || account.equals(AUTHOR.toString())
                        || account.equals(PUBLISHER.toString()))
                    && desktops.contains(device)
                    && permission.equals(ResourceAccess.READ);
              }

              public boolean desktopSessionActive(UUID tenant, String account, String device) {
                return validSession(tenant, account, device, ResourceAccess.READ);
              }
            },
            client -> cloudBinding.test(client));
    var keys = KeyPairGenerator.getInstance("Ed25519");
    releaseKey = keys.generateKeyPair();
    revocationKey = keys.generateKeyPair();
    downgradeKey = keys.generateKeyPair();
    signing =
        new ResourceSigning(
            "release",
            releaseKey.getPrivate(),
            "revoke",
            revocationKey.getPrivate(),
            "downgrade",
            downgradeKey.getPrivate());
    var events =
        new OutboxEventPublisher(
            jdbc, "resource", "resource", new EventSchemas(), JSON, clock, () -> {});
    var operations = new ResourceOperations(tx, db, access, events, clock);
    var catalogEvents =
        new CatalogEvents(
            new OutboxEventPublisher(jdbc, "resource", "resource", null, JSON, clock, () -> {}));
    catalog =
        new CatalogWorkflow(
            tx,
            db,
            access,
            operations,
            () -> store,
            () -> signing,
            enabled::get,
            new ResourceCursor(new byte[32], clock),
            catalogEvents,
            clock);
  }

  @AfterEach
  void close() {
    store.close();
  }

  AurigaPrincipal actor(UUID id) {
    return actor(id, TENANT);
  }

  AurigaPrincipal actor(UUID id, UUID tenant) {
    return new AurigaPrincipal(
        id.toString(),
        tenant,
        PrincipalType.USER,
        TokenContext.ADMIN,
        "test",
        null,
        "member",
        List.of(),
        PERMS,
        clock.instant(),
        clock.instant(),
        "test");
  }

  @ParameterizedTest
  @ValueSource(strings = {"plugin", "skill"})
  void installAccessLifecycle(String kind) throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false, kind);
          approvePublish(u);
          var manager = actor(PUBLISHER);
          var client = UUID.randomUUID();
          desktops.add(client.toString());
          var desktop =
              new AurigaPrincipal(
                  GENERAL.toString(),
                  TENANT,
                  PrincipalType.DEVICE,
                  TokenContext.DEVICE,
                  null,
                  client.toString(),
                  "member",
                  List.of(),
                  PERMS,
                  clock.instant(),
                  null,
                  "desktop");
          cloudBinding = ignored -> false;
          var portal =
              catalogPrincipal(GENERAL, TokenContext.PORTAL, null, Set.of(ResourceAccess.READ));
          var ordinaryAdmin =
              catalogPrincipal(GENERAL, TokenContext.ADMIN, null, Set.of(ResourceAccess.READ));
          var acl = catalog.installAccess();
          var rules = JSON.createObjectNode().put("scope", "selected").put("requestable", true);
          rules.putArray("groupIds");
          rules.putArray("memberIds");
          var policy = acl.put(manager, u.pkg, rules, key(), etag(acl.policy(manager, u.pkg)));
          assertError(
              CommonErrors.PRECONDITION_FAILED,
              () -> acl.put(manager, u.pkg, rules, key(), "\"0\""));
          assertError(CommonErrors.FORBIDDEN, () -> acl.policy(desktop, u.pkg));
          assertError(
              CommonErrors.NOT_FOUND, () -> catalog.detail(desktop, u.pkg, u.version, false));
          var page =
              catalog.list(
                  desktop,
                  null,
                  kind,
                  50,
                  null,
                  null,
                  1,
                  u.value.path("manifest").path("name").asString(),
                  null,
                  false,
                  null,
                  null,
                  true,
                  null,
                  false,
                  true);
          var summary = page.path("items").path(0);
          assertEquals("requestable", summary.path("installAccess").path("state").asString());
          assertTrue(summary.has("market"));
          assertFalse(summary.has("latestVersion"));
          assertTrue(summary.path("groupIds").isEmpty());
          var input = JSON.createObjectNode().put("reason", "needed");
          var req = acl.request(desktop, u.pkg, input, key());
          assertEquals(req, acl.request(desktop, u.pkg, input, key()));
          var id = uuid(req, "id");
          assertEquals(1, acl.requests(manager, "pending", u.pkg, 1, null).path("total").asInt());
          var grant =
              JSON.createObjectNode()
                  .put("decision", "approve")
                  .put("reason", "approved")
                  .put("expiresAt", clock.instant().plusSeconds(300).toString());
          assertError(
              CommonErrors.FORBIDDEN,
              () -> acl.decide(actor(GENERAL), id, grant, key(), etag(req)));
          var accepted = acl.decide(manager, id, grant, key(), etag(req));
          assertEquals("approved", accepted.path("status").asString());
          var d = delivery();
          d.select(desktop, choose(client, u, "install"), key(), "\"0\"");
          var ticket =
              JSON.createObjectNode()
                  .put("clientId", client.toString())
                  .put("installationRevision", 1);
          ticket.set("identity", identity(u));
          var issued = d.ticket(desktop, ticket, key(), "\"1\"");
          assertError(CommonErrors.NOT_FOUND, () -> d.ticket(portal, ticket, key(), "\"1\""));
          assertError(
              CommonErrors.NOT_FOUND, () -> d.installations(portal, client, kind, 50, null));
          assertError(
              CommonErrors.NOT_FOUND,
              () -> catalog.download(portal, u.pkg, u.version, null, false));
          acl.decide(
              manager,
              id,
              JSON.createObjectNode().put("decision", "revoke").put("reason", "revoked"),
              key(),
              etag(accepted));
          assertError(CommonErrors.NOT_FOUND, () -> d.ticket(desktop, ticket, key(), "\"1\""));
          assertError(
              CommonErrors.NOT_FOUND,
              () -> catalog.download(desktop, u.pkg, u.version, "payload", false));
          var download =
              JSON.createObjectNode()
                  .put("clientId", client.toString())
                  .put("ticket", issued.path("ticket").asString())
                  .put("artifactId", "payload");
          assertError(
              CommonErrors.NOT_FOUND, () -> d.download(desktop, download, key(), "\"1\"", false));
          for (var other : List.of(portal, ordinaryAdmin)) {
            assertError(
                CommonErrors.NOT_FOUND, () -> catalog.detail(other, u.pkg, u.version, false));
            assertError(
                CommonErrors.NOT_FOUND,
                () -> catalog.download(other, u.pkg, u.version, null, false));
            assertError(
                CommonErrors.NOT_FOUND,
                () -> catalog.download(other, u.pkg, u.version, "payload", false));
            assertError(
                CommonErrors.NOT_FOUND, () -> d.download(other, download, key(), "\"1\"", false));
            assertTrue(catalog.list(other, u.pkg, null, 50, null, null).path("items").isEmpty());
          }
          for (var cloud : List.of(UUID.randomUUID(), UUID.randomUUID())) {
            cloudBinding = id2 -> id2 == null || cloud.equals(id2);
            assertNotNull(catalog.detail(portal, u.pkg, u.version, false));
            try (var manifest = catalog.download(portal, u.pkg, u.version, null, false)) {
              assertArrayEquals(u.manifest, manifest.readAllBytes());
            }
            assertError(
                CommonErrors.NOT_FOUND, () -> d.download(portal, download, key(), "\"1\"", false));
            assertNotNull(d.installations(portal, cloud, kind, 50, null));
          }
          cloudBinding = ignored -> false;
          var again = acl.request(desktop, u.pkg, input, key());
          acl.decide(manager, uuid(again, "id"), grant, key(), etag(again));
          advance(301);
          assertEquals(1, acl.requests(manager, "expired", u.pkg, 50, null).path("total").asInt());
          assertError(
              CommonErrors.NOT_FOUND, () -> catalog.detail(desktop, u.pkg, u.version, false));
          var group = UUID.randomUUID();
          knownGroups.add(group);
          groups.put(GENERAL, Set.of(group));
          rules.putArray("groupIds").add(group.toString());
          acl.put(manager, u.pkg, rules, key(), etag(policy));
          assertNotNull(catalog.detail(desktop, u.pkg, u.version, false));
          groups.remove(GENERAL);
          assertError(
              CommonErrors.NOT_FOUND, () -> catalog.detail(desktop, u.pkg, u.version, false));
          assertNotNull(catalog.detail(actor(GENERAL), u.pkg, u.version, false));
          return null;
        });
  }

  private AurigaPrincipal catalogPrincipal(
      UUID account, TokenContext context, UUID client, Set<String> permissions) {
    return new AurigaPrincipal(
        account.toString(),
        TENANT,
        client == null ? PrincipalType.USER : PrincipalType.DEVICE,
        context,
        client == null ? "test" : null,
        client == null ? null : client.toString(),
        "member",
        List.of(),
        permissions,
        clock.instant(),
        null,
        "catalog");
  }

  @Test
  void restrictedAuthorCanFindAndWithdrawOwnSubmissionButCannotInstall() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false);
          approvePublish(u);
          var draft = draftSkillVersion(u, "1.1.0");
          var client = UUID.randomUUID();
          desktops.add(client.toString());
          var author =
              catalogPrincipal(AUTHOR, TokenContext.DEVICE, client, Set.of(ResourceAccess.READ));
          var manager =
              catalogPrincipal(
                  PUBLISHER, TokenContext.ADMIN, null, Set.of(CatalogInstallAccess.MANAGE));
          tx.write(
              () ->
                  db.update(
                      "UPDATE resource.catalog_package SET visibility='groups', group_ids=ARRAY[CAST(:g AS uuid)], install_scope='selected' WHERE tenant_id=:tenant AND id=:p",
                      db.args("p", u.pkg, "g", UUID.randomUUID())));
          assertNotNull(catalog.packageDetail(manager, u.pkg));
          assertNotNull(catalog.packageDetail(author, u.pkg));
          assertTrue(
              catalog
                  .list(author, u.pkg, null, 50, null, null)
                  .path("items")
                  .toString()
                  .contains(draft.version.toString()));
          var row = catalog.detail(author, u.pkg, draft.version, false);
          var why = JSON.createObjectNode().put("reason", "update");
          catalog.submit(author, u.pkg, draft.version, why, key(), etag(row));
          var pending = catalog.detail(author, u.pkg, draft.version, false);
          assertEquals(
              "draft",
              catalog
                  .cancelSubmission(author, u.pkg, draft.version, why, key(), etag(pending))
                  .path("state")
                  .asString());
          assertError(
              CommonErrors.NOT_FOUND,
              () -> catalog.download(author, u.pkg, u.version, null, false));
          assertError(
              CommonErrors.NOT_FOUND,
              () -> delivery().select(author, choose(client, u, "install"), key(), "\"0\""));
          return null;
        });
  }

  private AurigaPrincipal activeDesktop(UUID account) {
    var client = UUID.randomUUID();
    desktops.add(client.toString());
    return catalogPrincipal(account, TokenContext.DEVICE, client, Set.of(ResourceAccess.READ));
  }

  @Test
  void desktopReviewerSeesOtherAuthorsWithinExistingGroupScope() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var author = activeDesktop(AUTHOR);
          var reviewer = activeDesktop(GENERAL);
          var publisher = activeDesktop(PUBLISHER);
          var u = upload(author, false, "skill");
          ordinaryAuthors.add(GENERAL);
          assertError(
              CommonErrors.NOT_FOUND, () -> catalog.detail(reviewer, u.pkg, u.version, false));
          assertError(
              CommonErrors.FORBIDDEN, () -> catalog.governanceVersion(reviewer, u.pkg, u.version));
          ordinaryAuthors.remove(GENERAL);
          var reviewId =
              uuid(
                  catalog.submit(author, u.pkg, u.version, reason(), key(), etag(u.value)),
                  "reviewId");
          var group = UUID.randomUUID();
          groups.put(AUTHOR, Set.of(group));
          groups.put(PUBLISHER, Set.of(group));
          tx.write(
              () ->
                  db.update(
                      "UPDATE resource.catalog_package SET visibility='groups',group_ids=ARRAY[CAST(:g AS uuid)],install_scope='selected' WHERE tenant_id=:tenant AND id=:p",
                      db.args("p", u.pkg, "g", group)));
          assertError(CommonErrors.NOT_FOUND, () -> catalog.reviewDetail(reviewer, reviewId));
          groups.put(GENERAL, Set.of(group));
          var pending = queuedReview(reviewer, "skill", reviewId);
          assertNotNull(pending);
          assertEquals(
              "pending", catalog.reviewDetail(reviewer, reviewId).path("status").asString());
          assertNotNull(catalog.governancePackage(reviewer, u.pkg));
          assertNotNull(catalog.governanceVersion(reviewer, u.pkg, u.version));
          assertError(
              CommonErrors.NOT_FOUND, () -> catalog.detail(reviewer, u.pkg, u.version, false));
          var version = pending.path("version");
          var decision =
              JSON.createObjectNode()
                  .put("decision", "approve")
                  .put("reason", "checked")
                  .put("role", "general")
                  .put("versionRevision", version.path("revision").asLong())
                  .put("digest", version.path("digest").asString());
          assertError(
              CommonErrors.FORBIDDEN,
              () -> catalog.decide(author, reviewId, decision, key(), etag(pending)));
          var approved = catalog.decide(reviewer, reviewId, decision, key(), etag(pending));
          assertEquals("approved", approved.path("status").asString());
          String revision = etag(approved.path("version"));
          assertError(
              CommonErrors.FORBIDDEN,
              () -> catalog.publish(author, u.pkg, u.version, reason(), key(), revision));
          var published = catalog.publish(publisher, u.pkg, u.version, reason(), key(), revision);
          assertEquals("published", published.path("state").asString());
          assertError(
              CommonErrors.NOT_FOUND,
              () -> catalog.download(reviewer, u.pkg, u.version, null, false));
          groups.remove(GENERAL);
          assertError(CommonErrors.NOT_FOUND, () -> catalog.reviewDetail(reviewer, reviewId));
          return null;
        });
  }

  @Test
  void activeDesktopWithoutReadKeepsOnlyTheMarketSummary() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false, "plugin");
          approvePublish(u);
          var client = UUID.randomUUID();
          desktops.add(client.toString());
          var env =
              JSON.createObjectNode()
                  .put("clientId", client.toString())
                  .put("os", "windows")
                  .put("arch", "x64")
                  .put("nodeVersion", "24.22.3")
                  .put("dshVersion", "2.0.0");
          env.putArray("packageIds").add(u.pkg.toString());
          for (boolean revoked : List.of(false, true)) {
            if (revoked) deniedDevices.add(client.toString());
            var user =
                catalogPrincipal(
                    GENERAL,
                    TokenContext.DEVICE,
                    client,
                    revoked ? Set.of(ResourceAccess.READ) : Set.of());
            var summary =
                catalog
                    .list(
                        user,
                        null,
                        "plugin",
                        50,
                        null,
                        null,
                        1,
                        u.value.path("manifest").path("name").asString(),
                        null,
                        false,
                        null,
                        null,
                        true,
                        null,
                        false,
                        true)
                    .path("items")
                    .path(0);
            assertEquals(u.pkg.toString(), summary.path("id").asString());
            assertTrue(summary.has("market"));
            assertFalse(summary.has("latestVersion"));
            var decision = summary.path("installAccess");
            assertEquals("restricted", decision.path("state").asString());
            assertFalse(decision.path("reason").asString().isBlank());
            assertError(
                CommonErrors.FORBIDDEN, () -> delivery().desktop().plan(user, env, key(), "\"0\""));
            assertError(
                CommonErrors.FORBIDDEN,
                () -> catalog.installAccess().request(user, u.pkg, reason(), key()));
            assertError(
                CommonErrors.FORBIDDEN,
                () -> catalog.download(user, u.pkg, u.version, null, false));
          }
          return null;
        });
  }

  @Test
  void inheritedGroupStillRequiresReadAfterUnrelatedPolicyEdits() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false, "plugin");
          approvePublish(u);
          var manager = actor(PUBLISHER);
          var client = UUID.randomUUID();
          desktops.add(client.toString());
          var user = catalogPrincipal(GENERAL, TokenContext.DEVICE, client, Set.of());
          var group = UUID.randomUUID();
          knownGroups.add(group);
          groups.put(GENERAL, Set.of(group));
          externalMembers.add(GENERAL);
          withoutRead.add(GENERAL);
          var acl = catalog.installAccess();
          assertFalse(acl.policy(manager, u.pkg).path("requiresRead").asBoolean(true));
          tx.write(
              () ->
                  db.update(
                      """
                      UPDATE resource.catalog_package SET install_scope='selected',
                        install_groups=ARRAY[CAST(:g AS uuid)],install_requestable=false,
                        install_requires_read=true,install_revision=4 WHERE tenant_id=:tenant AND id=:p
                      """,
                      db.args("p", u.pkg, "g", group)));
          var edit = JSON.createObjectNode().put("scope", "selected").put("requestable", true);
          edit.putArray("groupIds").add(group.toString());
          var members = edit.putArray("memberIds");
          java.util.function.Supplier<JsonNode> save =
              () -> acl.put(manager, u.pkg, edit, key(), etag(acl.policy(manager, u.pkg)));
          Runnable denied =
              () -> {
                assertTrue(acl.policy(manager, u.pkg).path("requiresRead").asBoolean());
                assertError(
                    CommonErrors.NOT_FOUND, () -> catalog.detail(user, u.pkg, u.version, false));
                assertError(
                    CommonErrors.NOT_FOUND,
                    () -> catalog.download(user, u.pkg, u.version, null, false));
              };
          denied.run();
          save.get();
          denied.run();
          members.add(AUTHOR.toString());
          save.get();
          denied.run();
          members.removeAll();
          save.get();
          denied.run();
          edit.put("requestable", false);
          save.get();
          denied.run();
          members.add(GENERAL.toString());
          save.get();
          assertNotNull(catalog.detail(user, u.pkg, u.version, false));
          members.removeAll();
          save.get();
          denied.run();
          withoutRead.remove(GENERAL);
          var reader =
              catalogPrincipal(GENERAL, TokenContext.DEVICE, client, Set.of(ResourceAccess.READ));
          assertNotNull(catalog.detail(reader, u.pkg, u.version, false));
          return null;
        });
  }

  @Test
  void externalGrantIsDesktopOnlyAndVersionBound() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var first = upload(false);
          approvePublish(first);
          var next = nextSkillVersion(first, "1.1.0");
          var legacy = upload(false);
          approvePublish(legacy);
          var manager = actor(PUBLISHER);
          var client = UUID.randomUUID();
          desktops.add(client.toString());
          var user = catalogPrincipal(GENERAL, TokenContext.DEVICE, client, Set.of());
          externalMembers.add(GENERAL);
          withoutRead.add(GENERAL);
          var acl = catalog.installAccess();
          tx.write(
              () ->
                  db.update(
                      "UPDATE resource.catalog_package SET install_scope='tenant',install_requestable=false,install_requires_read=true WHERE tenant_id=:tenant AND id=:p",
                      db.args("p", legacy.pkg)));
          assertError(CommonErrors.FORBIDDEN, () -> access.member(user));
          assertError(
              CommonErrors.NOT_FOUND,
              () -> catalog.detail(user, legacy.pkg, legacy.version, false));
          var policy = JSON.createObjectNode().put("scope", "selected").put("requestable", false);
          policy.putArray("groupIds");
          policy.putArray("memberIds").add(GENERAL.toString());
          acl.put(manager, legacy.pkg, policy, key(), etag(acl.policy(manager, legacy.pkg)));
          assertNotNull(catalog.detail(user, legacy.pkg, legacy.version, false));
          // Simulate the compatible release requiring a capability absent from the current default.
          tx.write(
              () ->
                  db.update(
                      "UPDATE resource.catalog_version SET manifest=jsonb_set(manifest,'{permissions,tools}', jsonb_build_array('extra'::text)) WHERE tenant_id=:tenant AND id=:v",
                      db.args("v", first.version)));
          var reason = JSON.createObjectNode().put("reason", "use");
          var request =
              acl.request(
                  user,
                  first.pkg,
                  reason.deepCopy().put("versionId", next.version.toString()),
                  key());
          assertEquals(next.version.toString(), request.path("versionId").asString());
          var reader = access.catalogMember(user);
          // A pending request on the default release also prevents a second submission for
          // another compatible release, even when those releases have different permissions.
          java.util.function.Supplier<ObjectNode> compatible =
              () ->
                  tx.read(
                      () ->
                          acl.approvalRequired(
                              reader, first.pkg, first.version, JSON.createObjectNode()));
          assertEquals("pending", compatible.get().path("approvalState").asString());
          var alternative = reason.deepCopy().put("versionId", first.version.toString());
          assertError(
              CommonErrors.CONFLICT, () -> acl.request(user, first.pkg, alternative, key()));
          var approve =
              JSON.createObjectNode().put("decision", "approve").put("reason", "verified");
          acl.decide(manager, uuid(request, "id"), approve, key(), etag(request));
          assertNotNull(catalog.detail(user, next.pkg, next.version, false));
          assertError(
              CommonErrors.NOT_FOUND, () -> catalog.detail(user, first.pkg, first.version, false));
          assertError(
              CommonErrors.NOT_FOUND,
              () -> catalog.download(user, first.pkg, first.version, null, false));
          assertEquals("requestable", compatible.get().path("approvalState").asString());
          var rejected = acl.request(user, first.pkg, alternative, key());
          assertEquals("pending", compatible.get().path("approvalState").asString());
          acl.decide(
              manager,
              uuid(rejected, "id"),
              JSON.createObjectNode().put("decision", "reject").put("reason", "need details"),
              key(),
              etag(rejected));
          assertEquals("rejected", compatible.get().path("approvalState").asString());
          assertEquals("need details", compatible.get().path("approvalReason").asString());
          assertNotNull(catalog.detail(user, next.pkg, next.version, false));
          var expanded =
              acl.request(
                  user,
                  first.pkg,
                  reason.deepCopy().put("versionId", first.version.toString()),
                  key());
          assertEquals(first.version.toString(), expanded.path("versionId").asString());
          acl.decide(manager, uuid(expanded, "id"), approve, key(), etag(expanded));
          assertNotNull(catalog.detail(user, first.pkg, first.version, false));
          assertNotNull(delivery().select(user, choose(client, next, "install"), key(), "\"0\""));
          // A later expansion of the default must not invalidate the already approved older target.
          tx.write(
              () ->
                  db.update(
                      "UPDATE resource.catalog_version SET manifest=jsonb_set(manifest,'{permissions,tools}', jsonb_build_array('newer'::text)) WHERE tenant_id=:tenant AND id=:v",
                      db.args("v", next.version)));
          assertError(
              CommonErrors.NOT_FOUND, () -> catalog.detail(user, next.pkg, next.version, false));
          assertNotNull(catalog.detail(user, first.pkg, first.version, false));
          assertTrue(tx.<Boolean>read(() -> acl.allowsVersion(reader, first.pkg, first.version)));
          assertFalse(tx.<Boolean>read(() -> acl.allowsVersion(reader, next.pkg, next.version)));
          desktops.remove(client.toString());
          assertError(
              CommonErrors.FORBIDDEN, () -> catalog.detail(user, next.pkg, next.version, false));
          return null;
        });
  }

  @ParameterizedTest
  @ValueSource(ints = {0, 60, 300})
  void marketExpiryFollowsLongestCoveringGrantAcrossVersions(int seconds) throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var older = upload(false);
          approvePublish(older);
          var current = nextSkillVersion(older, "1.1.0");
          var manager = actor(PUBLISHER);
          var user = activeDesktop(GENERAL);
          var reader = access.catalogMember(user);
          var acl = catalog.installAccess();
          var policy = JSON.createObjectNode().put("scope", "selected").put("requestable", true);
          policy.putArray("groupIds");
          policy.putArray("memberIds");
          acl.put(manager, current.pkg, policy, key(), etag(acl.policy(manager, current.pkg)));
          tx.write(
              () ->
                  db.update(
                      "UPDATE resource.catalog_version SET manifest=jsonb_set(manifest,'{permissions,tools}', jsonb_build_array('extra'::text)) WHERE tenant_id=:tenant AND id=:v",
                      db.args("v", older.version)));
          java.util.function.Supplier<JsonNode> market =
              () ->
                  tx.read(
                      () -> {
                        var page = JSON.createObjectNode();
                        var item =
                            page.putArray("items").addObject().put("id", current.pkg.toString());
                        acl.decorate(reader, page);
                        return item.path("installAccess");
                      });
          var now = clock.instant();
          var first = acl.request(user, current.pkg, reason(), key());
          var grant = reason().put("decision", "approve");
          var firstExpiry = now.plusSeconds(120).toString();
          acl.decide(
              manager,
              uuid(first, "id"),
              grant.deepCopy().put("expiresAt", firstExpiry),
              key(),
              etag(first));
          var other =
              acl.request(
                  user, older.pkg, reason().put("versionId", older.version.toString()), key());
          // A pending request for a different version must not hide the current grant's expiry.
          assertEquals(firstExpiry, market.get().path("expiresAt").asString());
          if (seconds > 0) grant.put("expiresAt", now.plusSeconds(seconds).toString());
          acl.decide(manager, uuid(other, "id"), grant, key(), etag(other));
          var expected = JSON.createObjectNode().put("state", "allowed");
          if (seconds > 0)
            expected.put("expiresAt", now.plusSeconds(Math.max(seconds, 120)).toString());
          assertEquals(expected, market.get());
          advance(120);
          if (seconds == 60) {
            assertEquals("requestable", market.get().path("state").asString());
            assertFalse(market.get().has("expiresAt"));
            assertError(
                CommonErrors.NOT_FOUND,
                () -> catalog.detail(user, current.pkg, current.version, false));
          } else {
            assertEquals(expected, market.get());
            assertNotNull(catalog.detail(user, current.pkg, current.version, false));
          }
          return null;
        });
  }

  JsonNode approvePublish(Upload upload) {
    var review = decide(submit(upload), GENERAL, "general");
    if (upload.value.path("kind").asString().equals("plugin"))
      review = decide(review, SECURITY, "security");
    return publish(upload, review);
  }

  JsonNode assign(CatalogDelivery delivery, Upload upload, String scope, UUID target, String mode) {
    var body =
        JSON.createObjectNode()
            .put("scope", scope)
            .put("targetId", target.toString())
            .put("installationMode", mode);
    body.set("identity", identity(upload));
    return delivery.createAssignment(actor(PUBLISHER), body, key(), "\"0\"");
  }

  ObjectNode choose(UUID client, Upload upload, String action) {
    var body = JSON.createObjectNode().put("clientId", client.toString());
    body.set(
        "selection",
        JSON.createObjectNode().put("action", action).set("identity", identity(upload)));
    return body;
  }

  Upload nextSkillVersion(Upload first, String version) {
    var next = draftSkillVersion(first, version);
    approvePublish(next);
    return next;
  }

  Upload draftSkillVersion(Upload first, String version) {
    var manifest = (ObjectNode) first.value.path("manifest").deepCopy();
    manifest.put("version", version);
    byte[] raw = manifest.toString().getBytes(StandardCharsets.UTF_8);
    var value =
        catalog.upload(
            actor(AUTHOR),
            first.pkg,
            uploadMetadata(raw, version),
            raw,
            List.of(new ByteArrayInputStream(first.payload)),
            key(),
            etag(catalog.detail(actor(AUTHOR), first.pkg, null, false)));
    return new Upload(first.pkg, uuid(value, "id"), value, raw, first.payload);
  }

  private JsonNode purge(AurigaPrincipal admin, UUID p, JsonNode preview, String request) {
    String token = preview.path("token").asString();
    var body =
        JSON.createObjectNode().put("name", preview.path("name").asString()).put("token", token);
    return catalog.purge(admin, p, body, request, "\"" + token + "\"");
  }

  @Test
  void purgeHonorsPrivateDraftVisibilityPendingReviewAndActorBinding() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false);
          var owner = actor(AUTHOR);
          assertError(CommonErrors.NOT_FOUND, () -> catalog.purgePreview(actor(PUBLISHER), u.pkg));
          var before = catalog.purgePreview(owner, u.pkg);
          assertEquals(1, before.path("versionCount").asInt());
          assertError(CommonErrors.NOT_FOUND, () -> purge(actor(PUBLISHER), u.pkg, before, key()));
          assertError(
              CommonErrors.FORBIDDEN,
              () -> catalog.purgePreview(actor(AUTHOR, UUID.randomUUID()), u.pkg));
          submit(u);
          assertError(CommonErrors.PRECONDITION_FAILED, () -> purge(owner, u.pkg, before, key()));
          var pending = catalog.purgePreview(owner, u.pkg);
          assertEquals("[\"review\"]", pending.path("reasons").toString());
          assertError(
              CatalogStatePolicy.conflict().errorCode(), () -> purge(owner, u.pkg, pending, key()));
          return null;
        });
  }

  @ParameterizedTest
  @ValueSource(strings = {"skill", "plugin"})
  void purgeRetainsAuditAndRevocationsAndRetriesFilesAfterRecreation(String kind) throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false, kind);
          approvePublish(u);
          var admin = actor(PUBLISHER);
          if (kind.equals("skill")) nextSkillVersion(u, "1.1.0");
          var live = catalog.purgePreview(admin, u.pkg);
          assertEquals("[\"published\"]", live.path("reasons").toString());
          assertError(
              CatalogStatePolicy.conflict().errorCode(), () -> purge(admin, u.pkg, live, key()));
          catalog.withdraw(
              admin,
              u.pkg,
              u.version,
              reason().put("mode", "malicious"),
              key(),
              etag(catalog.detail(admin, u.pkg, u.version, false)));
          var revoked = tx.read(() -> db.revocations());
          var preview = catalog.purgePreview(admin, u.pkg);
          assertEquals(kind.equals("skill") ? 2 : 1, preview.path("versionCount").asInt());
          assertEquals(u.payload.length, preview.path("reclaimableBytes").asLong());
          assertTrue(preview.path("reasons").isEmpty());
          var withoutPublish =
              new AurigaPrincipal(
                  GENERAL.toString(),
                  TENANT,
                  PrincipalType.USER,
                  TokenContext.ADMIN,
                  "test",
                  null,
                  "member",
                  List.of(),
                  Set.of(ResourceAccess.READ),
                  clock.instant(),
                  null,
                  "test");
          assertError(CommonErrors.FORBIDDEN, () -> purge(withoutPublish, u.pkg, preview, key()));
          assertError(
              CommonErrors.PRECONDITION_FAILED, () -> purge(actor(AUTHOR), u.pkg, preview, key()));
          var wrong = (ObjectNode) preview.deepCopy();
          wrong.put("name", "incorrect");
          assertError(CommonErrors.VALIDATION_FAILED, () -> purge(admin, u.pkg, wrong, key()));
          advance(601);
          assertFalse(admin.steppedUpWithin(Duration.ofMinutes(10), clock.instant()));
          var request = key();
          var real = store;
          try {
            store = null;
            assertEquals(1, purge(admin, u.pkg, preview, request).path("pendingFiles").asInt());
          } finally {
            store = real;
          }
          assertError(CommonErrors.NOT_FOUND, () -> catalog.detail(admin, u.pkg, null, false));
          assertError(
              CommonErrors.NOT_FOUND,
              () -> catalog.download(admin, u.pkg, u.version, "payload", false));
          var newPack =
              catalog.create(
                  actor(AUTHOR),
                  JSON.createObjectNode()
                      .put("kind", kind)
                      .put("name", preview.path("name").asString())
                      .put("visibility", "tenant"),
                  key(),
                  "\"0\"");
          assertNotEquals(u.pkg, uuid(newPack, "id"));
          assertEquals(u.pkg, uuid(purge(admin, u.pkg, preview, request), "packageId"));
          assertEquals(
              newPack.path("id"),
              catalog.detail(actor(AUTHOR), uuid(newPack, "id"), null, false).path("id"));
          assertEquals(revoked, tx.read(() -> db.revocations()));
          assertEquals(
              1,
              tx.read(
                      () ->
                          db.rows(
                              """
                              SELECT id FROM resource.outbox_event
                               WHERE tenant_id=:tenant AND event_type='audit.recorded'
                                 AND subject_key=:p
                                 AND CAST(envelope AS jsonb)#>>'{data,action}'='resource.package.purge'
                              """,
                              db.args("p", u.pkg.toString())))
                  .size());
          assertFalse(
              tx.read(
                      () ->
                          db.rows(
                              "SELECT digest FROM resource.resource_revoked_artifact WHERE tenant_id=:tenant AND package_id=:p",
                              db.args("p", u.pkg)))
                  .isEmpty());
          assertFalse(
              tx.read(
                      () ->
                          db.rows(
                              "SELECT id FROM resource.outbox_event WHERE tenant_id=:tenant AND event_type='resource.catalog_version_published' AND subject_key=:p",
                              db.args("p", u.pkg.toString())))
                  .isEmpty());
          String digest = CatalogManifest.digest(u.payload);
          assertEquals(u.payload.length, store.stat(TENANT, digest).sizeBytes());
          advance(61);
          delivery().retryCleanup();
          assertError(CommonErrors.NOT_FOUND, () -> store.stat(TENANT, digest));
          return null;
        });
  }

  @Test
  void purgeDropsInactiveHistoryButPreservesOtherPackagesFiles() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false);
          approvePublish(u);
          var d = delivery();
          var client = UUID.randomUUID();
          d.select(actor(GENERAL), choose(client, u, "install"), key(), "\"0\"");
          var ticket =
              JSON.createObjectNode()
                  .put("clientId", client.toString())
                  .put("installationRevision", 1);
          ticket.set("identity", identity(u));
          d.ticket(actor(GENERAL), ticket, key(), "\"1\"");
          assign(d, u, "member", GENERAL, "required");
          var admin = actor(PUBLISHER);
          var before = catalog.purgePreview(admin, u.pkg);
          assertEquals(
              "[\"published\",\"assignment\",\"installation\",\"ticket\"]",
              before.path("reasons").toString());
          assertEquals(1, before.path("installationCount").asInt());
          assertEquals(1, before.path("assignmentCount").asInt());
          catalog.archivePackage(
              admin,
              u.pkg,
              reason().put("cascade", true),
              key(),
              etag(catalog.detail(admin, u.pkg, null, false)));
          var blocked = catalog.purgePreview(admin, u.pkg);
          assertEquals("[\"installation\",\"ticket\"]", blocked.path("reasons").toString());
          assertError(
              CatalogStatePolicy.conflict().errorCode(), () -> purge(admin, u.pkg, blocked, key()));
          var other = upload(actor(GENERAL), false, "skill");
          String digest = CatalogManifest.digest(u.payload);
          tx.write(
              () -> {
                db.update(
                    "UPDATE resource.catalog_installation SET document='{\"state\":\"removed\"}', market_installed=false WHERE tenant_id=:tenant AND package_id=:p",
                    db.args("p", u.pkg));
                return db.update(
                    """
          INSERT INTO resource.catalog_artifact(id,tenant_id,package_id,version_id,artifact_id,digest,size_bytes,role)
          VALUES (:id,:tenant,:p,:v,'shared',:digest,:bytes,'source_snapshot')
          """,
                    db.args(
                        "id",
                        UUID.randomUUID(),
                        "p",
                        other.pkg,
                        "v",
                        other.version,
                        "digest",
                        digest,
                        "bytes",
                        u.payload.length));
              });
          advance(86401);
          var fresh = actor(PUBLISHER);
          var ready = catalog.purgePreview(fresh, u.pkg);
          assertTrue(ready.path("reasons").isEmpty());
          assertEquals(0, ready.path("reclaimableBytes").asLong());
          assertEquals(0, purge(fresh, u.pkg, ready, key()).path("pendingFiles").asInt());
          assertEquals(u.payload.length, store.stat(TENANT, digest).sizeBytes());
          return null;
        });
  }

  private JsonNode clean(JsonNode preview, String request, Upload... uploads) {
    var token = preview.path("token").asString();
    var body = JSON.createObjectNode().put("token", token);
    var ids = body.putArray("ids");
    for (var u : uploads) ids.add(u.version.toString());
    return catalog.cleanup(actor(PUBLISHER), uploads[0].pkg, body, request, "\"" + token + "\"");
  }

  private JsonNode cleanupItem(JsonNode preview, Upload u) {
    for (var item : preview.path("items")) if (uuid(item, "id").equals(u.version)) return item;
    throw new AssertionError("Missing version");
  }

  @Test
  void cleanupRejectsCurrentAndStaleBatchAndPreservesSharedBytes() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var first = upload(false);
          approvePublish(first);
          var second = nextSkillVersion(first, "1.1.0");
          var admin = actor(PUBLISHER);
          var before = catalog.cleanupPreview(admin, first.pkg);
          assertEquals(first.payload.length, before.path("totalBytes").asLong());
          assertEquals(0, before.path("reclaimableBytes").asLong());
          assertEquals(
              2, cleanupItem(before, first).path("files").get(0).path("references").asInt());
          assertEquals("current", cleanupItem(before, second).path("reasons").get(0).asString());
          assertError(
              CatalogStatePolicy.conflict().errorCode(), () -> clean(before, key(), first, second));
          assertError(CommonErrors.VALIDATION_FAILED, () -> clean(before, key(), first, first));
          var third = nextSkillVersion(first, "1.2.0");
          assertError(CommonErrors.PRECONDITION_FAILED, () -> clean(before, key(), first));
          var preview = catalog.cleanupPreview(admin, first.pkg);
          var request = key();
          var after = clean(preview, request, first, second);
          assertEquals(after, clean(preview, request, first, second));
          assertError(CommonErrors.CONFLICT, () -> clean(preview, request, third));
          for (var old : List.of(first, second)) {
            assertEquals("cleaned", cleanupItem(after, old).path("status").asString());
            assertError(
                CommonErrors.NOT_FOUND,
                () -> catalog.download(admin, old.pkg, old.version, "payload", false));
            var history = catalog.detail(admin, old.pkg, old.version, false);
            assertEquals("withdrawn", history.path("state").asString());
            assertTrue(history.has("resourceEnvelope"));
            assertTrue(history.path("filesRetired").asBoolean());
          }
          assertEquals(
              1, cleanupItem(after, third).path("files").get(0).path("references").asInt());
          try (var stream = catalog.download(admin, third.pkg, third.version, "payload", false)) {
            assertArrayEquals(first.payload, stream.readAllBytes());
          }
          var other = UUID.randomUUID();
          TenantContext.run(
              other,
              () ->
                  assertError(
                      CommonErrors.NOT_FOUND,
                      () -> catalog.cleanupPreview(actor(PUBLISHER, other), first.pkg)));
          return null;
        });
  }

  @ParameterizedTest
  @ValueSource(strings = {"skill", "plugin"})
  void cleanupArchivedReleasesRetriesOnlyExplicitlyRequestedBytes(String kind) throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false, kind);
          approvePublish(u);
          var admin = actor(PUBLISHER);
          catalog.archivePackage(
              admin,
              u.pkg,
              reason().put("cascade", true),
              key(),
              etag(catalog.detail(admin, u.pkg, null, false)));
          String digest = CatalogManifest.digest(u.payload);
          var preview = catalog.cleanupPreview(admin, u.pkg);
          assertEquals(u.payload.length, preview.path("reclaimableBytes").asLong());
          var real = store;
          try {
            store = null;
            var after = clean(preview, key(), u);
            assertEquals("failed", cleanupItem(after, u).path("status").asString());
            assertError(
                CommonErrors.NOT_FOUND,
                () -> catalog.download(admin, u.pkg, u.version, "payload", false));
          } finally {
            store = real;
          }
          assertEquals(u.payload.length, store.stat(TENANT, digest).sizeBytes());
          advance(61);
          delivery().retryCleanup();
          var after = catalog.cleanupPreview(admin, u.pkg);
          assertEquals("cleaned", cleanupItem(after, u).path("status").asString());
          assertEquals(0, after.path("totalBytes").asLong());
          assertError(CommonErrors.NOT_FOUND, () -> store.stat(TENANT, digest));
          return null;
        });
  }

  @Test
  void cleanupRechecksAssignmentsUniqueClientsAndUnexpiredTickets() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false);
          approvePublish(u);
          var d = delivery();
          UUID client = UUID.randomUUID();
          d.select(actor(GENERAL), choose(client, u, "install"), key(), "\"0\"");
          var ticket =
              JSON.createObjectNode()
                  .put("clientId", client.toString())
                  .put("installationRevision", 1);
          ticket.set("identity", identity(u));
          d.ticket(actor(GENERAL), ticket, key(), "\"1\"");
          d.select(actor(SECURITY), choose(client, u, "install"), key(), "\"0\"");
          nextSkillVersion(u, "1.1.0");
          var admin = actor(PUBLISHER);
          var before = catalog.cleanupPreview(admin, u.pkg);
          var rule = assign(d, u, "member", GENERAL, "required");
          assertTrue(
              TenantContext.call(
                      UUID.randomUUID(),
                      () ->
                          tx.read(
                              () ->
                                  db.rows(
                                      "SELECT id FROM resource.catalog_assignment WHERE id=:id",
                                      db.args("id", uuid(rule, "id")))))
                  .isEmpty());
          assertError(CommonErrors.PRECONDITION_FAILED, () -> clean(before, key(), u));
          var preview = catalog.cleanupPreview(admin, u.pkg);
          var item = cleanupItem(preview, u);
          assertEquals(1, item.path("installationCount").asInt());
          assertEquals(
              "[\"assignment\",\"installation\",\"ticket\"]", item.path("reasons").toString());
          assertError(CatalogStatePolicy.conflict().errorCode(), () -> clean(preview, key(), u));
          d.removeAssignment(admin, uuid(rule, "id"), key(), "\"1\"");
          advance(86401);
          assertEquals(
              "[\"installation\"]",
              cleanupItem(catalog.cleanupPreview(admin, u.pkg), u).path("reasons").toString());
          return null;
        });
  }

  @Test
  void removingInactiveAssignmentDoesNotAdvanceRevisionOrEmitAnotherEvent() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var upload = upload(false);
          approvePublish(upload);
          var delivery = delivery();
          var rule = assign(delivery, upload, "member", GENERAL, "required");
          assertEquals(rule, delivery.assignment(actor(PUBLISHER), uuid(rule, "id")));
          assertEquals(
              rule, tx.read(() -> delivery.assignment(actor(PUBLISHER), uuid(rule, "id"))));
          var first = delivery.removeAssignment(actor(PUBLISHER), uuid(rule, "id"), key(), "\"1\"");
          assertEquals(first, delivery.assignment(actor(PUBLISHER), uuid(rule, "id")));
          UUID otherTenant = UUID.randomUUID();
          TenantContext.run(
              otherTenant,
              () ->
                  assertError(
                      CommonErrors.NOT_FOUND,
                      () -> delivery.assignment(actor(PUBLISHER, otherTenant), uuid(rule, "id"))));
          long events =
              tx.read(
                  () ->
                      ((Number)
                              db.row(
                                      "SELECT count(*) AS n FROM resource.outbox_event WHERE tenant_id=:tenant",
                                      db.args())
                                  .get("n"))
                          .longValue());
          var second =
              delivery.removeAssignment(actor(PUBLISHER), uuid(rule, "id"), key(), "\"2\"");
          assertEquals(first, second);
          assertEquals(
              events,
              tx.read(
                  () ->
                      ((Number)
                              db.row(
                                      "SELECT count(*) AS n FROM resource.outbox_event WHERE tenant_id=:tenant",
                                      db.args())
                                  .get("n"))
                          .longValue()));
          return null;
        });
  }

  @ParameterizedTest
  @ValueSource(booleans = {true, false})
  void memberReconciliationIsolatesOnePackageAndRecoversAfterFailure(boolean installed)
      throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var bad = upload(false);
          var good = upload(false);
          approvePublish(bad);
          approvePublish(good);
          var delivery = delivery();
          UUID client = UUID.randomUUID();
          if (installed)
            delivery.select(actor(GENERAL), choose(client, bad, "install"), key(), "\"0\"");
          delivery.select(actor(GENERAL), choose(client, good, "install"), key(), "\"0\"");
          assign(delivery, bad, "member", GENERAL, "required");
          assign(delivery, good, "member", GENERAL, "required");
          var owner = new JdbcTemplate(roles.owner().dataSource());
          String constraint = "fixture_" + UUID.randomUUID().toString().replace("-", "");
          owner.execute(
              "ALTER TABLE resource.catalog_installation ADD CONSTRAINT "
                  + constraint
                  + " CHECK(package_id <> '"
                  + bad.pkg
                  + "'::uuid OR revision < "
                  + (installed ? 2 : 1)
                  + ")");
          try {
            var items =
                delivery.installations(actor(GENERAL), client, "skill", 50, null).path("items");
            assertEquals(installed ? 2 : 1, items.size());
            for (var item : items) {
              boolean failed = item.path("resource").path("identity").equals(identity(bad));
              assertEquals("applying", item.path("state").asString());
              assertEquals(
                  failed ? "optional" : "required",
                  item.path("resource").path("installationMode").asString());
            }
            var failures =
                delivery
                    .installations(actor(GENERAL), client, "skill", 50, null)
                    .path("assignmentFailures");
            assertEquals(1, failures.size());
            assertEquals(bad.pkg.toString(), failures.get(0).path("packageId").asString());
            assertTrue(
                delivery
                    .installations(actor(AUTHOR), client, "skill", 50, null)
                    .path("assignmentFailures")
                    .isEmpty());
            assertTrue(
                TenantContext.call(
                        UUID.randomUUID(),
                        () ->
                            tx.read(
                                () ->
                                    db.rows(
                                        "SELECT package_id FROM resource.catalog_assignment_failure WHERE target_id=:target",
                                        db.args("target", client))))
                    .isEmpty());
          } finally {
            owner.execute(
                "ALTER TABLE resource.catalog_installation DROP CONSTRAINT " + constraint);
          }
          for (var item :
              delivery.installations(actor(GENERAL), client, "skill", 50, null).path("items")) {
            assertEquals("required", item.path("resource").path("installationMode").asString());
            assertEquals(
                !installed && item.path("resource").path("identity").equals(identity(bad)) ? 1 : 2,
                item.path("installationRevision").asLong());
            assertEquals("applying", item.path("state").asString());
          }
          assertTrue(
              delivery
                  .installations(actor(GENERAL), client, "skill", 50, null)
                  .path("assignmentFailures")
                  .isEmpty());
          return null;
        });
  }

  @Test
  void memberFailuresPreserveInstallationAndDoNotRewriteUnchangedFailure() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var first = upload(false);
          approvePublish(first);
          var second = nextSkillVersion(first, "1.1.0");
          catalog = spy(catalog);
          doAnswer(
                  call -> {
                    Map<String, Object> version = call.getArgument(1);
                    if (second.version.equals(version.get("id")))
                      throw new AurigaException(CommonErrors.UNAVAILABLE);
                    return call.callRealMethod();
                  })
              .when(catalog)
              .envelope(any(), anyMap(), anyLong());
          var delivery = delivery();
          UUID client = UUID.randomUUID();
          assign(delivery, first, "member", GENERAL, "default");
          var original =
              delivery
                  .installations(actor(GENERAL), client, "skill", 50, null)
                  .path("items")
                  .get(0)
                  .deepCopy();
          var upgrade = assign(delivery, second, "member", GENERAL, "default");
          var failed = delivery.installations(actor(GENERAL), client, "skill", 50, null);
          assertEquals(
              original,
              failed.path("items").get(0),
              "a transient failure must not mutate installation state or revision");
          var physical =
              tx.read(
                  () ->
                      db.row(
                          "SELECT xmin::text AS xid,updated_at,error_code FROM resource.catalog_assignment_failure WHERE tenant_id=:tenant AND target_id=:target AND package_id=:pkg",
                          db.args("target", client, "pkg", first.pkg)));
          advance(10);
          delivery.installations(actor(GENERAL), client, "skill", 50, null);
          assertEquals(
              physical,
              tx.read(
                  () ->
                      db.row(
                          "SELECT xmin::text AS xid,updated_at,error_code FROM resource.catalog_assignment_failure WHERE tenant_id=:tenant AND target_id=:target AND package_id=:pkg",
                          db.args("target", client, "pkg", first.pkg))),
              "unchanged failures must not rewrite PostgreSQL rows");
          delivery.removeAssignment(actor(PUBLISHER), uuid(upgrade, "id"), key(), "\"1\"");
          var recovered = delivery.installations(actor(GENERAL), client, "skill", 50, null);
          assertEquals(
              original,
              recovered.path("items").get(0),
              "recovering the original policy must not reinstall unchanged bytes");
          assertTrue(recovered.path("assignmentFailures").isEmpty());
          return null;
        });
  }

  @Test
  void unchangedInstallationListDoesNotWaitForTenantOrPackageWriters() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var upload = upload(false);
          approvePublish(upload);
          var delivery = delivery();
          UUID client = UUID.randomUUID();
          assign(delivery, upload, "member", GENERAL, "default");
          delivery.installations(actor(GENERAL), client, "skill", 50, null);
          var locked = new java.util.concurrent.CountDownLatch(1);
          var release = new java.util.concurrent.CountDownLatch(1);
          try (var workers = java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor()) {
            var blocker =
                workers.submit(
                    () ->
                        TenantContext.call(
                            TENANT,
                            () ->
                                tx.write(
                                    () -> {
                                      db.lock("catalog-assignments");
                                      catalog.pkg(access.member(actor(GENERAL)), upload.pkg, false);
                                      locked.countDown();
                                      try {
                                        assertTrue(
                                            release.await(
                                                10, java.util.concurrent.TimeUnit.SECONDS));
                                      } catch (InterruptedException e) {
                                        Thread.currentThread().interrupt();
                                        throw new RuntimeException(e);
                                      }
                                      return true;
                                    })));
            try {
              assertTrue(locked.await(10, java.util.concurrent.TimeUnit.SECONDS));
              var read =
                  workers.submit(
                      () ->
                          TenantContext.call(
                              TENANT,
                              () ->
                                  delivery.installations(
                                      actor(GENERAL), client, "skill", 50, null)));
              assertEquals(
                  1, read.get(5, java.util.concurrent.TimeUnit.SECONDS).path("items").size());
            } finally {
              release.countDown();
              blocker.get(10, java.util.concurrent.TimeUnit.SECONDS);
            }
          }
          return null;
        });
  }

  @Test
  void olderRequiredRulePreservesDesktopHighWaterAndOptionalCannotRaiseIt() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var first = upload(false);
          approvePublish(first);
          var second = nextSkillVersion(first, "1.1.0");
          var delivery = delivery();
          UUID client = UUID.randomUUID();
          delivery.select(actor(GENERAL), choose(client, second, "install"), key(), "\"0\"");
          advance(86401);
          var rule = assign(delivery, first, "member", GENERAL, "required");
          var third = nextSkillVersion(first, "1.2.0");
          assign(delivery, third, "member", GENERAL, "optional");
          var other = upload(false);
          approvePublish(other);
          assign(delivery, other, "member", GENERAL, "default");
          var items =
              delivery.installations(actor(GENERAL), client, "skill", 50, null).path("items");
          assertEquals(2, items.size());
          var installed =
              java.util.stream.StreamSupport.stream(items.spliterator(), false)
                  .filter(
                      n ->
                          n.path("resource")
                              .path("identity")
                              .path("packageId")
                              .asString()
                              .equals(first.pkg.toString()))
                  .findFirst()
                  .orElseThrow();
          assertEquals(identity(second), installed.path("resource").path("identity"));
          assertTrue(
              Instant.parse(installed.path("resource").path("lease").path("expiresAt").asString())
                  .isAfter(clock.instant()),
              "governance change refreshes the exact installed version lease");
          assertEquals("required", installed.path("resource").path("installationMode").asString());
          delivery.removeAssignment(actor(PUBLISHER), uuid(rule, "id"), key(), "\"1\"");
          var revision = installed.path("installationRevision").asLong();
          var restored =
              delivery.installations(actor(GENERAL), client, "skill", 50, null).path("items");
          var current =
              java.util.stream.StreamSupport.stream(restored.spliterator(), false)
                  .filter(n -> n.path("resource").path("identity").equals(identity(second)))
                  .findFirst()
                  .orElseThrow();
          assertEquals("optional", current.path("resource").path("installationMode").asString());
          assertEquals(revision + 1, current.path("installationRevision").asLong());
          long currentRevision = current.path("installationRevision").asLong();
          delivery.select(
              actor(GENERAL),
              choose(client, second, "disable"),
              key(),
              "\"" + currentRevision + "\"");
          var enabled =
              delivery.select(
                  actor(GENERAL),
                  choose(client, second, "enable"),
                  key(),
                  "\"" + (currentRevision + 1) + "\"");
          assertEquals(identity(second), enabled.path("resource").path("identity"));
          assertEquals("ENABLED", enabled.path("resource").path("desiredState").asString());
          return null;
        });
  }

  @ParameterizedTest
  @CsvSource({
    "required,malicious",
    "default,malicious",
    "default,withdrawn",
    "required,removed",
    "default,removedWithdrawn"
  })
  void mandatoryRulesRecoverAfterUnavailableHighVersion(String mode, String scenario)
      throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var first = upload(false);
          approvePublish(first);
          nextSkillVersion(first, "1.1.0");
          var manifest = (ObjectNode) first.value.path("manifest").deepCopy();
          manifest.put("version", "1.2.0");
          byte[] payload =
              archive(
                  manifest.path("name").asString(),
                  "Example",
                  "Distinct third-version documentation.",
                  "SKILL.md");
          ((ObjectNode) manifest.path("artifacts").get(0))
              .put("digest", CatalogManifest.digest(payload))
              .put("sizeBytes", payload.length);
          byte[] raw = manifest.toString().getBytes(StandardCharsets.UTF_8);
          var uploaded =
              catalog.upload(
                  actor(AUTHOR),
                  first.pkg,
                  uploadMetadata(raw, "1.2.0"),
                  raw,
                  List.of(new ByteArrayInputStream(payload)),
                  key(),
                  etag(catalog.detail(actor(AUTHOR), first.pkg, null, false)));
          var third = new Upload(first.pkg, uuid(uploaded, "id"), uploaded, raw, payload);
          approvePublish(third);
          UUID target = UUID.randomUUID();
          var delivery = delivery();
          delivery.select(actor(GENERAL), choose(target, third, "install"), key(), "\"0\"");
          if (scenario.startsWith("removed"))
            delivery.select(actor(GENERAL), choose(target, third, "remove"), key(), "\"1\"");
          // Keep the package enabled independently of v3: withdrawing the current default disables
          // the entire package, in which case no version is available and recovery is forbidden.
          nextSkillVersion(first, "1.3.0");
          assign(delivery, first, "member", GENERAL, mode);
          if (!scenario.equals("removed"))
            catalog.withdraw(
                actor(PUBLISHER),
                third.pkg,
                third.version,
                reason().put("mode", scenario.equals("malicious") ? "malicious" : "withdrawn"),
                key(),
                etag(catalog.detail(actor(AUTHOR), third.pkg, third.version, false)));
          var page = delivery.installations(actor(GENERAL), target, "skill", 50, null);
          if (mode.equals("default") && scenario.startsWith("removed")) {
            assertTrue(page.path("assignmentFailures").isEmpty());
            assertEquals(
                "REMOVED",
                page.path("items").get(0).path("resource").path("desiredState").asString());
            return null;
          }
          if (!scenario.equals("malicious")) {
            assertFalse(page.path("assignmentFailures").isEmpty());
            assertTrue(
                java.util.stream.StreamSupport.stream(page.path("items").spliterator(), false)
                    .noneMatch(item -> item.path("resource").has("downgradeAuthorization")));
            return null;
          }
          assertTrue(page.path("assignmentFailures").isEmpty());
          var resource = page.path("items").get(0).path("resource");
          assertEquals(identity(first), resource.path("identity"));
          assertEquals(mode, resource.path("installationMode").asString());
          assertEquals("ENABLED", resource.path("desiredState").asString());
          var authorization = resource.path("downgradeAuthorization");
          assertEquals("revocation", authorization.path("reason").asString());
          assertEquals(GENERAL.toString(), authorization.path("ownerId").asString());
          assertEquals(target.toString(), authorization.path("instanceId").asString());
          var trust = JSON.createObjectNode();
          trust.set(
              "downgrade",
              JSON.createObjectNode()
                  .put("kid", "downgrade")
                  .put(
                      "publicKeySpkiBase64",
                      Base64.getEncoder().encodeToString(downgradeKey.getPublic().getEncoded())));
          var input = (ObjectNode) authorization.deepCopy();
          input.set("authorization", authorization);
          input.put("now", clock.instant().toString());
          input.putArray("usedAuthorizationIds");
          var verifier = new CatalogTrust(trust);
          verifier.verify("downgrade", input);
          input.put("ownerId", UUID.randomUUID().toString());
          assertEquals(
              "downgrade_scope",
              assertThrows(
                      IllegalArgumentException.class, () -> verifier.verify("downgrade", input))
                  .getMessage());
          input.put("ownerId", GENERAL.toString());
          input.withArray("usedAuthorizationIds").add(authorization.path("authorizationId"));
          assertEquals(
              "downgrade_replay",
              assertThrows(
                      IllegalArgumentException.class, () -> verifier.verify("downgrade", input))
                  .getMessage());
          if (mode.equals("default")) {
            long revision = page.path("items").get(0).path("installationRevision").asLong();
            delivery.select(
                actor(GENERAL), choose(target, first, "disable"), key(), "\"" + revision + "\"");
            var enabled =
                delivery.select(
                    actor(GENERAL),
                    choose(target, first, "enable"),
                    key(),
                    "\"" + (revision + 1) + "\"");
            assertNotEquals(
                authorization.path("authorizationId"),
                enabled.path("resource").path("downgradeAuthorization").path("authorizationId"));
          }
          return null;
        });
  }

  @ParameterizedTest
  @ValueSource(strings = {"plugin", "skill"})
  void assignmentsMergeModeAndPinnedVersionAndPreserveDefaultDisable(String kind) {
    TenantContext.run(
        TENANT,
        () -> {
          try {
            var first = upload(false, kind);
            approvePublish(first);
            var delivery = delivery();
            UUID client = UUID.randomUUID();
            assign(delivery, first, "member", GENERAL, "default");
            delivery.installations(actor(GENERAL), client, kind, 50, null);
            String disableKey = key();
            delivery.select(actor(GENERAL), choose(client, first, "disable"), disableKey, "\"1\"");
            var manifest = (ObjectNode) first.value.path("manifest").deepCopy();
            manifest.put("version", "1.1.0");
            byte[] bytes =
                kind.equals("plugin")
                    ? pluginArchive(
                        manifest.path("plugin").path("packageName").asString(),
                        "1.1.0",
                        "package/package.json",
                        false,
                        false)
                    : first.payload;
            ((ObjectNode) manifest.path("artifacts").get(0))
                .put("digest", CatalogManifest.digest(bytes))
                .put("sizeBytes", bytes.length);
            byte[] raw = manifest.toString().getBytes(StandardCharsets.UTF_8);
            var value =
                catalog.upload(
                    actor(AUTHOR),
                    first.pkg,
                    uploadMetadata(raw, "1.1.0"),
                    raw,
                    List.of(new ByteArrayInputStream(bytes)),
                    key(),
                    etag(catalog.detail(actor(AUTHOR), first.pkg, null, false)));
            var second = new Upload(first.pkg, uuid(value, "id"), value, raw, bytes);
            approvePublish(second);
            assign(delivery, second, "tenant", TENANT, "default");
            var item =
                delivery.installations(actor(GENERAL), client, kind, 50, null).path("items").get(0);
            assertEquals(identity(second), item.path("resource").path("identity"));
            assertEquals("DISABLED", item.path("resource").path("desiredState").asString());
            assign(delivery, first, "member", GENERAL, "required");
            item =
                delivery.installations(actor(GENERAL), client, kind, 50, null).path("items").get(0);
            assertEquals(identity(second), item.path("resource").path("identity"));
            assertEquals("required", item.path("resource").path("installationMode").asString());
            assertEquals("ENABLED", item.path("resource").path("desiredState").asString());
            assertEquals(
                "resource.installation_required",
                assertThrows(
                        AurigaException.class,
                        () ->
                            delivery.select(
                                actor(GENERAL),
                                choose(client, first, "disable"),
                                disableKey,
                                "\"1\""))
                    .errorCode()
                    .code());
            var revision = "\"" + item.path("installationRevision").asLong() + "\"";
            assertEquals(
                "resource.distribution_locked",
                assertThrows(
                        AurigaException.class,
                        () ->
                            delivery.select(
                                actor(GENERAL), choose(client, first, "install"), key(), revision))
                    .errorCode()
                    .code());
            var foreign =
                JSON.createObjectNode()
                    .put("scope", "member")
                    .put("targetId", GENERAL.toString())
                    .put("installationMode", "required");
            foreign.set("identity", identity(second).put("tenantId", UUID.randomUUID().toString()));
            assertError(
                CommonErrors.NOT_FOUND,
                () -> delivery.createAssignment(actor(PUBLISHER), foreign, key(), "\"0\""));
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @ParameterizedTest
  @CsvSource({
    "plugin,required",
    "plugin,default",
    "plugin,optional",
    "skill,required",
    "skill,default",
    "skill,optional"
  })
  void assignmentModesControlMemberInstallation(String kind, String mode) {
    TenantContext.run(
        TENANT,
        () -> {
          try {
            var upload = upload(false, kind);
            approvePublish(upload);
            var delivery = delivery();
            UUID client = UUID.randomUUID();
            assign(delivery, upload, "tenant", TENANT, mode);
            personalAllowed.set(false);
            var page = delivery.installations(actor(GENERAL), client, kind, 50, null);
            assertFalse(page.path("allowPersonalPlugins").asBoolean());
            JsonNode installed;
            if (mode.equals("optional")) {
              assertTrue(page.path("items").isEmpty());
              installed =
                  delivery.select(
                      actor(GENERAL), choose(client, upload, "install"), key(), "\"0\"");
            } else {
              installed = page.path("items").get(0);
              assertEquals(
                  installed,
                  delivery
                      .installations(actor(GENERAL), client, kind, 50, null)
                      .path("items")
                      .get(0));
            }
            assertEquals(mode, installed.path("resource").path("installationMode").asString());
            var renewal =
                JSON.createObjectNode()
                    .put("clientId", client.toString())
                    .put("installationRevision", 1)
                    .put("selectionRevision", 1)
                    .put(
                        "releaseSequence",
                        installed.path("resource").path("releaseSequence").asLong());
            renewal.set("identity", identity(upload));
            assertEquals(
                mode,
                delivery
                    .renew(actor(GENERAL), renewal, key(), "\"1\"")
                    .path("resource")
                    .path("installationMode")
                    .asString());
            assertFalse(catalog.detail(actor(GENERAL), upload.pkg, null, false).has("level"));
            if (mode.equals("required")) {
              assertEquals(
                  "resource.installation_required",
                  assertThrows(
                          AurigaException.class,
                          () ->
                              delivery.select(
                                  actor(GENERAL),
                                  choose(client, upload, "disable"),
                                  key(),
                                  "\"1\""))
                      .errorCode()
                      .code());
            } else {
              var disabled =
                  delivery.select(
                      actor(GENERAL), choose(client, upload, "disable"), key(), "\"1\"");
              assertEquals("DISABLED", disabled.path("resource").path("desiredState").asString());
              assertEquals(
                  "DISABLED",
                  delivery
                      .installations(actor(GENERAL), client, kind, 50, null)
                      .path("items")
                      .get(0)
                      .path("resource")
                      .path("desiredState")
                      .asString());
            }
            if (mode.equals("required")) {
              assertEquals(
                  "resource.installation_required",
                  assertThrows(
                          AurigaException.class,
                          () ->
                              delivery.select(
                                  actor(GENERAL),
                                  choose(client, upload, "remove"),
                                  key(),
                                  mode.equals("required") ? "\"1\"" : "\"2\""))
                      .errorCode()
                      .code());
            } else {
              var removed =
                  delivery.select(actor(GENERAL), choose(client, upload, "remove"), key(), "\"2\"");
              assertEquals("REMOVED", removed.path("resource").path("desiredState").asString());
              assertEquals(
                  ResourceSigning.canonical(removed),
                  ResourceSigning.canonical(
                      delivery
                          .installations(actor(GENERAL), client, kind, 50, null)
                          .path("items")
                          .get(0)));
              var reinstall = upload;
              if (mode.equals("default") && kind.equals("skill")) {
                reinstall = nextSkillVersion(upload, "1.1.0");
                assign(delivery, reinstall, "tenant", TENANT, mode);
                var retained =
                    delivery
                        .installations(actor(GENERAL), client, kind, 50, null)
                        .path("items")
                        .get(0);
                assertEquals("REMOVED", retained.path("resource").path("desiredState").asString());
                assertEquals(3, retained.path("installationRevision").asLong());
              }
              var restored =
                  delivery.select(
                      actor(GENERAL), choose(client, reinstall, "install"), key(), "\"3\"");
              assertEquals("ENABLED", restored.path("resource").path("desiredState").asString());
            }
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @ParameterizedTest
  @ValueSource(strings = {"plugin", "skill"})
  void overlappingScopesTakeStrictestAndRevocationDropsMandatorySet(String kind) {
    TenantContext.run(
        TENANT,
        () -> {
          try {
            var upload = upload(false, kind);
            var published = approvePublish(upload);
            var delivery = delivery();
            UUID group = UUID.randomUUID(), client = UUID.randomUUID();
            knownGroups.add(group);
            groups.put(GENERAL, Set.of(group));
            assign(delivery, upload, "tenant", TENANT, "optional");
            var def = assign(delivery, upload, "group", group, "default");
            var req = assign(delivery, upload, "member", GENERAL, "required");
            var item =
                delivery.installations(actor(GENERAL), client, kind, 50, null).path("items").get(0);
            assertEquals("required", item.path("resource").path("installationMode").asString());
            delivery.removeAssignment(actor(PUBLISHER), uuid(req, "id"), key(), etag(req));
            item =
                delivery.installations(actor(GENERAL), client, kind, 50, null).path("items").get(0);
            assertEquals("default", item.path("resource").path("installationMode").asString());
            groups.put(GENERAL, Set.of());
            item =
                delivery.installations(actor(GENERAL), client, kind, 50, null).path("items").get(0);
            assertEquals("optional", item.path("resource").path("installationMode").asString());
            groups.put(GENERAL, Set.of(group));
            item =
                delivery.installations(actor(GENERAL), client, kind, 50, null).path("items").get(0);
            assertEquals("default", item.path("resource").path("installationMode").asString());
            catalog.withdraw(
                actor(PUBLISHER),
                upload.pkg,
                upload.version,
                reason().put("mode", "malicious"),
                key(),
                etag(published));
            item =
                delivery.installations(actor(GENERAL), client, kind, 50, null).path("items").get(0);
            assertEquals("optional", item.path("resource").path("installationMode").asString());
            assertEquals("REMOVED", item.path("resource").path("desiredState").asString());
            assertEquals(
                "resource.catalog_assignment_changed",
                tx.read(
                        () ->
                            db.row(
                                "SELECT event_type FROM resource.outbox_event WHERE tenant_id=:tenant AND subject_key=:id AND event_type='resource.catalog_assignment_changed' LIMIT 1",
                                db.args("id", def.path("id").asString())))
                    .get("event_type"));
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @Test
  void assignmentPagesFilterCurrentPackageVisibilityWithoutBlockingVisibleRules() {
    TenantContext.run(
        TENANT,
        () -> {
          try {
            var hidden = upload(false);
            var visible = upload(false);
            approvePublish(hidden);
            approvePublish(visible);
            var delivery = delivery();
            var hiddenRule = assign(delivery, hidden, "member", GENERAL, "optional");
            var visibleRule = assign(delivery, visible, "member", GENERAL, "default");
            tx.write(
                () ->
                    db.update(
                        "UPDATE resource.catalog_package SET visibility='groups',group_ids=CAST(:groups AS uuid[]) WHERE tenant_id=:tenant AND id=:p",
                        db.args("p", hidden.pkg, "groups", "{" + UUID.randomUUID() + "}")));
            var page = delivery.assignments(actor(PUBLISHER), 200, null);
            assertEquals(page.path("items").size(), page.path("total").asLong(-1));
            var filtered =
                delivery.assignments(
                    actor(PUBLISHER),
                    1,
                    null,
                    visibleRule.path("identity").path("kind").asString(),
                    "member",
                    "default");
            assertTrue(filtered.path("total").asLong() > 0);
            assertEquals("member", filtered.path("items").get(0).path("scope").asString());
            assertEquals(
                "default", filtered.path("items").get(0).path("installationMode").asString());
            var ids = new HashSet<String>();
            page.path("items").forEach(item -> ids.add(item.path("id").asString()));
            assertTrue(ids.contains(visibleRule.path("id").asString()));
            assertFalse(ids.contains(hiddenRule.path("id").asString()));
            assertEquals(
                visibleRule, delivery.assignment(actor(PUBLISHER), uuid(visibleRule, "id")));
            assertError(
                CommonErrors.NOT_FOUND,
                () -> delivery.assignment(actor(PUBLISHER), uuid(hiddenRule, "id")));
            assertError(
                CommonErrors.NOT_FOUND,
                () ->
                    delivery.removeAssignment(
                        actor(PUBLISHER), uuid(hiddenRule, "id"), key(), etag(hiddenRule)));
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @Test
  void assignmentTargetsRequireTenantAndVisibilityAndRejectInstanceScope() {
    TenantContext.run(
        TENANT,
        () -> {
          try {
            var upload = upload(false, "plugin");
            approvePublish(upload);
            var delivery = delivery();
            assertError(
                CommonErrors.NOT_FOUND,
                () -> assign(delivery, upload, "tenant", UUID.randomUUID(), "required"));
            assertError(
                CommonErrors.NOT_FOUND,
                () -> assign(delivery, upload, "group", UUID.randomUUID(), "default"));
            tx.write(
                () ->
                    db.update(
                        "UPDATE resource.catalog_package SET visibility='members' WHERE tenant_id=:tenant AND id=:p",
                        db.args("p", upload.pkg)));
            externalMembers.add(SECURITY);
            assertError(
                CommonErrors.NOT_FOUND,
                () -> assign(delivery, upload, "member", SECURITY, "required"));
            tx.write(
                () ->
                    db.update(
                        "UPDATE resource.catalog_package SET visibility='tenant' WHERE tenant_id=:tenant AND id=:p",
                        db.args("p", upload.pkg)));
            assertError(
                CommonErrors.VALIDATION_FAILED,
                () -> assign(delivery, upload, "instance", UUID.randomUUID(), "required"));
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  static void assertError(ErrorCode expected, org.junit.jupiter.api.function.Executable action) {
    assertEquals(expected, assertThrows(AurigaException.class, action).errorCode());
  }

  static String key() {
    return UUID.randomUUID().toString();
  }

  static String etag(JsonNode n) {
    return "\"" + n.path("revision").asLong() + "\"";
  }

  static ObjectNode reason() {
    return JSON.createObjectNode().put("reason", "tested");
  }

  JsonNode create() {
    return create(actor(AUTHOR));
  }

  private JsonNode create(AurigaPrincipal author) {
    return catalog.create(
        author,
        JSON.createObjectNode()
            .put("kind", "skill")
            .put("name", "skill-" + key())
            .put("visibility", "tenant"),
        key(),
        "\"0\"");
  }

  @ParameterizedTest
  @ValueSource(strings = {"auriga-dsh", "@deepseek-ai/dsh", "@deepseek-ai/reserved-plugin"})
  void uploadRejectsDeploymentOwnedPluginNames(String packageName) throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var upload = upload(false, "plugin");
          var manifest = (ObjectNode) upload.value.path("manifest").deepCopy();
          manifest.put("version", "1.1.0");
          ((ObjectNode) manifest.path("plugin")).put("packageName", packageName);
          var payload = pluginArchive(packageName, "1.1.0", "package/package.json", false, false);
          ((ObjectNode) manifest.path("artifacts").get(0))
              .put("digest", CatalogManifest.digest(payload))
              .put("sizeBytes", payload.length);
          byte[] raw = manifest.toString().getBytes(StandardCharsets.UTF_8);
          assertError(
              CommonErrors.VALIDATION_FAILED,
              () ->
                  catalog.upload(
                      actor(AUTHOR),
                      upload.pkg,
                      uploadMetadata(raw, "1.1.0"),
                      raw,
                      List.of(new ByteArrayInputStream(payload)),
                      key(),
                      etag(catalog.detail(actor(AUTHOR), upload.pkg, null, false))));
          return null;
        });
  }

  record Upload(UUID pkg, UUID version, JsonNode value, byte[] manifest, byte[] payload) {}

  @Test
  void marketPaginationSearchAndCounters() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var first = upload(false, "plugin");
          var second = upload(false, "plugin");
          approvePublish(first);
          approvePublish(second);
          String search = "资源\\市场%" + key();
          tx.write(
              () ->
                  jdbc.update(
                      """
                      UPDATE resource.catalog_version
                      SET manifest=jsonb_set(manifest - 'localizedTags' - 'usage', '{plugin,tags}', jsonb_build_array(?::text, '字段末尾', '起始字段'))
                      WHERE tenant_id=? AND id IN (?,?)
                      """,
                      search,
                      TENANT,
                      first.version,
                      second.version));
          var d = delivery();
          var client = UUID.randomUUID();
          var otherClient = UUID.randomUUID();
          var installed =
              d.select(actor(GENERAL), memberSelection(first, client, "install"), key(), "\"0\"");
          var installedElsewhere =
              d.select(
                  actor(GENERAL), memberSelection(first, otherClient, "install"), key(), "\"0\"");
          d.report(actor(GENERAL), memberReport(installed, "applied"), key(), "\"1\"");
          d.report(actor(GENERAL), memberReport(installed, "disabled"), key(), "\"1\"");
          d.report(actor(GENERAL), memberReport(installedElsewhere, "applied"), key(), "\"1\"");
          assertEquals(2L, installationCount(first.pkg));

          var star = JSON.createObjectNode().put("starred", true);
          assertEquals(
              1, catalog.star(actor(GENERAL), second.pkg, star, key()).path("starCount").asInt());
          assertEquals(
              1, catalog.star(actor(GENERAL), second.pkg, star, key()).path("starCount").asInt());

          for (String sort : List.of("installationCount", "starCount", "publishedAt", "name")) {
            var all = catalog.list(actor(GENERAL), null, "plugin", 2, null, null, 1, search, sort);
            assertEquals(2, all.path("total").asInt());
            var firstPage =
                catalog.list(actor(GENERAL), null, "plugin", 1, null, null, 1, search, sort);
            var nextPage =
                catalog.list(actor(GENERAL), null, "plugin", 1, null, null, 2, search, sort);
            var empty =
                catalog.list(
                    actor(GENERAL), null, "plugin", 1, null, null, Integer.MAX_VALUE, search, sort);
            assertEquals(all.path("items").get(0), firstPage.path("items").get(0));
            assertEquals(all.path("items").get(1), nextPage.path("items").get(0));
            assertTrue(empty.path("items").isEmpty());
            assertEquals(2, empty.path("total").asInt());
            if (sort.equals("installationCount"))
              assertEquals(first.pkg, uuid(firstPage.path("items").get(0), "id"));
            if (sort.equals("starCount"))
              assertEquals(second.pkg, uuid(firstPage.path("items").get(0), "id"));
          }
          var escaped =
              catalog.list(
                  actor(GENERAL), null, "plugin", 2, null, null, 1, search.replace("%", "_"), null);
          assertEquals(0, escaped.path("total").asInt());
          assertTrue(escaped.path("items").isEmpty());
          for (var unmatched : List.of(search.replace("\\", ""), "字段末尾起始字段")) {
            var result =
                catalog.list(actor(GENERAL), null, "plugin", 2, null, null, 1, unmatched, null);
            assertEquals(0, result.path("total").asInt());
            assertTrue(result.path("items").isEmpty());
          }

          assertEquals(
              0,
              catalog
                  .star(actor(GENERAL), second.pkg, star.put("starred", false), key())
                  .path("starCount")
                  .asInt());
          d.report(actor(GENERAL), memberReport(installed, "removed"), key(), "\"1\"");
          assertEquals(1L, installationCount(first.pkg));
          d.report(actor(GENERAL), memberReport(installedElsewhere, "removed"), key(), "\"1\"");
          assertEquals(0L, installationCount(first.pkg));
          return null;
        });
  }

  private long installationCount(UUID pkg) {
    return tx.read(
        () ->
            jdbc.queryForObject(
                "SELECT installation_count FROM resource.catalog_market_count WHERE tenant_id=? AND package_id=?",
                Long.class,
                TENANT,
                pkg));
  }

  @Test
  void skillEngagementCountsAndOrdersDesktopDownloadsSeparatelyFromInstalls() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          String term = "market-" + key().substring(0, 10);
          var downloaded = upload(false, "skill", term);
          var liked = upload(false, "skill", term);
          approvePublish(downloaded);
          approvePublish(liked);
          var reader = actor(GENERAL);
          var client = UUID.randomUUID();
          var delivery = delivery();
          var installed =
              delivery.select(
                  reader, memberSelection(downloaded, client, "install"), key(), "\"0\"");
          var request =
              JSON.createObjectNode()
                  .put("clientId", client.toString())
                  .put("installationRevision", 1);
          request.set("identity", identity(downloaded));
          var ticket = delivery.ticket(reader, request, key(), "\"1\"");
          var download =
              JSON.createObjectNode()
                  .put("clientId", client.toString())
                  .put("ticket", ticket.path("ticket").asString())
                  .put("artifactId", "missing");
          assertThrows(
              AurigaException.class,
              () -> delivery.download(reader, download, key(), "\"1\"", false));
          assertEquals(
              0,
              catalog
                  .packageDetail(reader, downloaded.pkg, true)
                  .path("market")
                  .path("downloadCount")
                  .asLong(-1));
          download.put("artifactId", "payload");
          try (var stream = delivery.download(reader, download, key(), "\"1\"", false)) {
            assertArrayEquals(downloaded.payload, stream.readAllBytes());
          }
          assertThrows(
              AurigaException.class,
              () -> delivery.download(reader, download, key(), "\"1\"", false));
          delivery.report(reader, memberReport(installed, "applied"), key(), "\"1\"");
          var removal =
              delivery.select(
                  reader, memberSelection(downloaded, client, "remove"), key(), "\"1\"");
          delivery.report(reader, memberReport(removal, "removed"), key(), "\"2\"");
          var market = catalog.packageDetail(reader, downloaded.pkg, true).path("market");
          assertEquals(0, market.path("installationCount").asLong(-1));
          assertEquals(1, market.path("downloadCount").asLong(-1));
          assertFalse(
              catalog.packageDetail(reader, downloaded.pkg).path("market").has("downloadCount"));

          var star = JSON.createObjectNode().put("starred", true);
          assertEquals(1, catalog.star(reader, liked.pkg, star, key()).path("starCount").asLong());
          assertTrue(
              catalog.packageDetail(reader, liked.pkg).path("market").path("starred").asBoolean());
          assignCategories(List.of(downloaded.pkg), "personalization");
          assignCategories(List.of(liked.pkg), "search");
          var legacy = catalog.list(reader, null, "skill", 1, null, null, 1, term, null);
          assertFalse(legacy.has("categoryOptions"));
          assertFalse(legacy.path("items").get(0).has("categories"));
          var defaultOrder =
              catalog.list(
                  reader, null, "skill", 1, null, null, 1, term, null, false, null, null, false,
                  null, true);
          var options = defaultOrder.path("categoryOptions");
          assertEquals("personalization", options.get(0).path("id").asString());
          assertEquals("search", options.get(1).path("id").asString());
          assertEquals(downloaded.pkg, uuid(defaultOrder.path("items").get(0), "id"));
          assertFalse(defaultOrder.path("items").get(0).path("market").has("downloadCount"));
          assertEquals(
              downloaded.pkg,
              uuid(
                  catalog
                      .list(reader, null, "skill", 1, null, null, 1, term, "downloadCount")
                      .path("items")
                      .get(0),
                  "id"));
          catalog.star(reader, downloaded.pkg, star, key());
          var firstPage = catalog.list(reader, null, "skill", 1, null, null, 1, term, null);
          assertEquals(downloaded.pkg, uuid(firstPage.path("items").get(0), "id"));
          assertEquals(
              liked.pkg,
              uuid(
                  catalog
                      .list(reader, null, "skill", 1, null, null, 2, term, null)
                      .path("items")
                      .get(0),
                  "id"));
          var countedPage =
              catalog.list(
                  reader, null, "skill", 1, null, null, 1, term, null, false, null, null, true);
          assertEquals(
              1, countedPage.path("items").get(0).path("market").path("downloadCount").asLong(-1));
          assertEquals(
              0,
              catalog
                  .star(reader, liked.pkg, star.put("starred", false), key())
                  .path("starCount")
                  .asLong());
          return null;
        });
  }

  @Test
  void versionUploadsRequireBothBilingualFields() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          for (String kind : List.of("plugin", "skill")) {
            var first = upload(false, kind);
            for (String missing : List.of("localizedTags", "usage")) {
              var manifest = (ObjectNode) JSON.readTree(first.manifest);
              manifest.put("version", "1.1.0");
              byte[] payload =
                  kind.equals("skill")
                      ? first.payload
                      : pluginArchive(
                          manifest.path("plugin").path("packageName").asString(),
                          "1.1.0",
                          "package/package.json",
                          false,
                          false);
              ((ObjectNode) manifest.path("artifacts").get(0))
                  .put("digest", CatalogManifest.digest(payload))
                  .put("sizeBytes", payload.length);
              manifest.remove(missing);
              byte[] raw = JSON.writeValueAsBytes(manifest);
              var metadata = uploadMetadata(raw, "1.1.0");
              var error =
                  assertThrows(
                      AurigaException.class,
                      () ->
                          catalog.upload(
                              actor(AUTHOR),
                              first.pkg,
                              metadata,
                              raw,
                              List.of(new ByteArrayInputStream(payload)),
                              key(),
                              etag(catalog.detail(actor(AUTHOR), first.pkg, null, false))));
              assertEquals("common.validation_failed", error.errorCode().code());
            }
          }
          return null;
        });
  }

  private ObjectNode assignment(List<UUID> packages, String... categories) {
    var body = JSON.createObjectNode().put("action", "assign");
    body.set("packageIds", JSON.valueToTree(packages));
    body.set("categoryIds", JSON.valueToTree(categories));
    return body;
  }

  private JsonNode assignCategories(List<UUID> packages, String... categories) {
    var actor = actor(PUBLISHER);
    return catalog.updateTaxonomy(
        actor, assignment(packages, categories), key(), etag(catalog.taxonomy(actor)));
  }

  @ParameterizedTest
  @ValueSource(strings = {"plugin", "skill"})
  void onlyOriginalAuthorSeesCurrentRejectionInSingleAdminVersion(String kind) throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false, kind);
          var author =
              catalogPrincipal(
                  AUTHOR,
                  TokenContext.ADMIN,
                  null,
                  Set.of(ResourceAccess.READ, "resource.versions.submit"));
          var pending = submit(u);
          var afterApproval = decide(pending, GENERAL, "general");
          var field = "authorRejectionReason";
          var reasonText = "Please describe who will receive this version.";
          var rejection = rejectForAuthor(afterApproval, reasonText);
          assertEquals("rejected", rejection.path("status").asString());
          assertFalse(rejection.path("version").has(field));
          var current = catalog.detail(author, u.pkg, u.version, false);
          assertEquals(reasonText, current.path(field).asString());
          assertFalse(current.has("decisions"));
          assertFalse(current.has("reviewerId"));
          assertFalse(current.has("reviewerName"));
          assertFalse(current.has("reviewerDepartment"));
          assertFalse(current.toString().contains(GENERAL.toString()));
          assertFalse(current.toString().contains(SECURITY.toString()));
          assertFalse(
              catalog.list(author, u.pkg, kind, 50, null, null).toString().contains(reasonText));
          assertFalse(catalog.detail(actor(GENERAL), u.pkg, u.version, true).has(field));
          assertError(
              CommonErrors.NOT_FOUND,
              () -> catalog.detail(actor(GENERAL), u.pkg, u.version, false));
          var portal =
              catalogPrincipal(AUTHOR, TokenContext.PORTAL, null, Set.of(ResourceAccess.READ));
          assertFalse(catalog.detail(portal, u.pkg, u.version, false).has(field));
          assertFalse(catalog.detail(activeDesktop(AUTHOR), u.pkg, u.version, false).has(field));

          var normalBinding = cloudBinding;
          try {
            cloudBinding = ignored -> true;
            assertFalse(catalog.detail(author, u.pkg, u.version, false).has(field));
          } finally {
            cloudBinding = normalBinding;
          }

          var next = catalog.submit(author, u.pkg, u.version, reason(), key(), etag(current));
          assertNotEquals(rejection.path("reviewId"), next.path("reviewId"));
          assertFalse(catalog.detail(author, u.pkg, u.version, false).has(field));
          rejectForAuthor(next, "Clarify the permissions.");
          var second = catalog.detail(author, u.pkg, u.version, false);
          assertEquals("Clarify the permissions.", second.path(field).asString());
          assertFalse(second.toString().contains(reasonText));
          assertTrue(
              catalog
                  .reviewDetail(actor(GENERAL), uuid(rejection, "reviewId"))
                  .toString()
                  .contains(reasonText));
          return null;
        });
  }

  private JsonNode rejectForAuthor(JsonNode review, String reasonText) {
    var version = review.path("version");
    return catalog.decide(
        actor(SECURITY),
        uuid(review, "reviewId"),
        JSON.createObjectNode()
            .put("decision", "reject")
            .put("role", "security")
            .put("reason", reasonText)
            .put("versionRevision", version.path("revision").asLong())
            .put("digest", version.path("digest").asString()),
        key(),
        etag(review));
  }

  @Test
  void taxonomyApprovesAtQuorumAndBulkEditsDoNotRewriteSignedVersions() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var one = upload(false, "plugin", "pptx");
          var two = upload(false, "skill", "PowerPoint");
          var pending = submit(one);
          var version = pending.path("version");
          var body =
              JSON.createObjectNode()
                  .put("decision", "approve")
                  .put("reason", "checked")
                  .put("role", "general")
                  .put("versionRevision", version.path("revision").asLong())
                  .put("digest", version.path("digest").asString());
          body.putArray("categoryIds").add("documentation").add("visualization");
          var review =
              catalog.decide(actor(GENERAL), uuid(pending, "reviewId"), body, key(), etag(pending));
          assertEquals(body.path("categoryIds"), review.path("categoryIds"));
          assertFalse(pending.has("categoryIds"));
          assertFalse(catalog.packageDetail(actor(AUTHOR), one.pkg).has("categories"));
          var approved = decide(review, SECURITY, "security");
          publish(one, approved);
          approvePublish(two);
          var reader = actor(GENERAL);
          var admin = actor(PUBLISHER);
          var detail = catalog.packageDetail(reader, one.pkg);
          assertFalse(detail.has("categories"));
          assertEquals("documentation", approved.path("categoryIds").get(0).asString());
          assertEquals("presentation", detail.path("localizedTags").path("en").get(0).asString());
          var before = catalog.taxonomy(admin);
          var create =
              JSON.createObjectNode()
                  .put("action", "saveCategory")
                  .put("zh", "Example" + key())
                  .put("en", "Example" + key())
                  .put("icon", "")
                  .put("sort", 0)
                  .put("enabled", true);
          var created = catalog.updateTaxonomy(admin, create, key(), etag(before));
          String id = created.path("categories").get(0).path("id").asString();
          var batch = assignment(List.of(one.pkg, two.pkg), id, "documentation");
          assertThrows(
              AurigaException.class,
              () -> catalog.updateTaxonomy(admin, batch, key(), etag(before)));
          String idem = key();
          var assigned = catalog.updateTaxonomy(admin, batch, idem, etag(created));
          assertEquals(assigned, catalog.updateTaxonomy(admin, batch, idem, etag(created)));
          var disable = create.put("id", id).put("enabled", false);
          assertThrows(
              AurigaException.class,
              () -> catalog.updateTaxonomy(admin, disable, key(), etag(assigned)));
          assertThrows(
              AurigaException.class,
              () -> assignCategories(List.of(one.pkg, UUID.randomUUID()), "documentation"));
          var page =
              catalog.list(
                  reader,
                  null,
                  null,
                  1,
                  null,
                  null,
                  1,
                  "presentation",
                  "name",
                  false,
                  "presentation",
                  "en",
                  false,
                  id,
                  false);
          assertEquals(
              id, page.path("items").get(0).path("categories").get(0).path("id").asString());
          assertEquals(2, page.path("total").asInt());
          assertEquals(
              JSON.valueToTree(List.of("presentation")), page.path("tagOptions").path("en"));
          var merge =
              JSON.createObjectNode()
                  .put("action", "mergeCategory")
                  .put("id", id)
                  .put("targetId", "documentation");
          catalog.updateTaxonomy(admin, merge, key(), etag(assigned));
          var result = catalog.packageDetail(reader, one.pkg);
          var after = catalog.reviewDetail(reader, uuid(approved, "reviewId"));
          assertEquals(1, after.path("categoryIds").size());
          assertEquals("documentation", after.path("categoryIds").get(0).asString());
          assertEquals(detail.path("revision"), result.path("revision"));
          assertEquals(
              version.path("manifest"),
              catalog.detail(reader, one.pkg, one.version, false).path("manifest"));
          return null;
        });
  }

  private JsonNode approveCategory(JsonNode review, UUID reviewer, String role, String category) {
    var version = review.path("version");
    var body =
        JSON.createObjectNode()
            .put("decision", "approve")
            .put("reason", "checked")
            .put("role", role)
            .put("versionRevision", version.path("revision").asLong())
            .put("digest", version.path("digest").asString());
    body.putArray("categoryIds").add(category);
    return catalog.decide(actor(reviewer), uuid(review, "reviewId"), body, key(), etag(review));
  }

  @Test
  void categoryDecisionInvalidatesOtherReviewsWithoutChangingPublishVersion() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var first = upload(false, "skill");
          var second = draftSkillVersion(first, "1.0.1");
          var a = submit(first);
          var b = submit(second);
          var approved = approveCategory(a, GENERAL, "general", "documentation");
          assertError(
              CommonErrors.PRECONDITION_FAILED,
              () -> approveCategory(b, GENERAL, "general", "search"));
          var refreshed = catalog.reviewDetail(actor(GENERAL), uuid(b, "reviewId"));
          assertEquals("documentation", refreshed.path("categoryIds").get(0).asString());
          approveCategory(refreshed, GENERAL, "general", "knowledge");
          assertError(
              CommonErrors.PRECONDITION_FAILED,
              () -> approveCategory(approved, GENERAL, "general", "documentation"));
          publish(first, approved);
          assertEquals(
              "knowledge",
              catalog
                  .reviewDetail(actor(GENERAL), uuid(approved, "reviewId"))
                  .path("categoryIds")
                  .get(0)
                  .asString());
          return null;
        });
  }

  @Test
  void legacyDecisionDoesNotRestoreSupersededProposal() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var plugin = upload(false, "plugin");
          var pending = submit(plugin);
          var version = pending.path("version");
          var raise =
              JSON.createObjectNode()
                  .put("decision", "approve")
                  .put("reason", "two reviewers")
                  .put("role", "general")
                  .put("riskLevel", "r2")
                  .put("versionRevision", version.path("revision").asLong())
                  .put("digest", version.path("digest").asString());
          var raised =
              catalog.decide(
                  actor(GENERAL), uuid(pending, "reviewId"), raise, key(), etag(pending));
          var proposed = approveCategory(raised, GENERAL, "general", "search");
          assertEquals("pending", proposed.path("status").asString());
          var approved = approveCategory(proposed, SECURITY, "security", "documentation");
          var again = decide(approved, GENERAL, "general");
          assertEquals("documentation", again.path("categoryIds").get(0).asString());
          assignCategories(List.of(plugin.pkg), "development");
          assertError(CommonErrors.PRECONDITION_FAILED, () -> decide(again, GENERAL, "general"));
          var fresh = catalog.reviewDetail(actor(GENERAL), uuid(again, "reviewId"));
          assertEquals(
              "development",
              decide(fresh, GENERAL, "general").path("categoryIds").get(0).asString());
          publish(plugin, again);
          return null;
        });
  }

  @Test
  void pendingReviewCannotOverwriteNewerTaxonomyAssignment() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var upload = upload(false, "skill");
          assertThrows(
              AurigaException.class, () -> assignCategories(List.of(upload.pkg), "search"));
          var pending = submit(upload);
          assignCategories(List.of(upload.pkg), "knowledge");
          assertThrows(AurigaException.class, () -> decide(pending, GENERAL, "general"));
          var fresh = catalog.reviewDetail(actor(GENERAL), uuid(pending, "reviewId"));
          assertEquals("knowledge", fresh.path("categoryIds").get(0).asString());
          return null;
        });
  }

  @Test
  void skillMarketFiltersBilingualTagsAcrossPages() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          String tag = "topic-" + key().substring(0, 10);
          var matching = upload(false, "skill", tag);
          var other = upload(false, "skill", tag + "-other");
          var pending = submit(matching);
          assertFalse(pending.path("version").has("usage"));
          var reviewer = catalog.reviewDetail(actor(GENERAL), uuid(pending, "reviewId"));
          var reviewedManifest = reviewer.path("version").path("manifest");
          assertEquals("用作示例。", reviewedManifest.path("usage").path("zh-CN").asString());
          assertEquals(
              "中文-" + tag, reviewedManifest.path("localizedTags").path("zh-CN").get(0).asString());
          publish(matching, decide(pending, GENERAL, "general"));
          approvePublish(other);
          var result =
              catalog.list(
                  actor(GENERAL),
                  null,
                  "skill",
                  1,
                  null,
                  null,
                  1,
                  null,
                  "name",
                  false,
                  "中文-" + tag,
                  "zh-CN");
          assertEquals(1, result.path("total").asInt());
          assertEquals(matching.pkg, uuid(result.path("items").get(0), "id"));
          assertTrue(result.path("tagOptions").path("en").toString().contains(tag + "-other"));
          assertFalse(result.path("items").get(0).has("usage"));
          assertEquals(
              "中文-" + tag,
              result.path("items").get(0).path("localizedTags").path("zh-CN").get(0).asString());
          var detail = catalog.detail(actor(GENERAL), matching.pkg, matching.version, false);
          assertFalse(detail.has("usage"));
          assertFalse(detail.has("localizedTags"));
          assertEquals(reviewedManifest, detail.path("manifest"));
          var pack = catalog.packageDetail(actor(GENERAL), matching.pkg);
          assertEquals(reviewedManifest.path("usage"), pack.path("usage"));
          assertEquals(reviewedManifest.path("localizedTags"), pack.path("localizedTags"));
          var wrongLanguage =
              catalog.list(
                  actor(GENERAL),
                  null,
                  "skill",
                  1,
                  null,
                  null,
                  1,
                  null,
                  "name",
                  false,
                  "中文-" + tag,
                  "en");
          assertEquals(0, wrongLanguage.path("total").asInt());
          return null;
        });
  }

  @Test
  void catalogWithoutVisibleLabelsOmitsTagOptions() throws Exception {
    UUID tenant = UUID.randomUUID();
    TenantContext.call(
        tenant,
        () -> {
          var author = actor(AUTHOR, tenant);
          var empty = catalog.list(author, null, "plugin", 1, null, null, 1, null, null);
          assertTrue(empty.path("items").isEmpty());
          assertEquals(0, empty.path("total").asInt());
          assertFalse(empty.has("tagOptions"));

          var fixture = upload(author, false, "plugin");
          var manifest = (ObjectNode) JSON.readTree(fixture.manifest);
          manifest.remove(List.of("localizedTags", "usage"));
          byte[] raw = JSON.writeValueAsBytes(manifest);
          tx.write(
              () ->
                  jdbc.update(
                      """
                      UPDATE resource.catalog_version
                      SET manifest=CAST(? AS jsonb), manifest_bytes=?, digest=?
                      WHERE tenant_id=? AND id=?
                      """,
                      manifest.toString(),
                      raw,
                      CatalogManifest.digest(raw),
                      tenant,
                      fixture.version));

          var historical = catalog.list(author, null, "plugin", 1, null, null, 1, null, null);
          assertEquals(1, historical.path("total").asInt());
          assertEquals(fixture.pkg, uuid(historical.path("items").get(0), "id"));
          assertFalse(historical.path("items").get(0).has("localizedTags"));
          assertFalse(historical.has("tagOptions"));
          return null;
        });
  }

  @Test
  void marketTagFiltersBeforePaginationAndRespectsVisibleVersions() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var matching = upload(false, "plugin", "auriga-card-tag");
          var otherMatch = upload(false, "plugin", "auriga-card-tag");
          var similar = upload(false, "plugin", "auriga-card-tag-similar");
          var draft = upload(false, "plugin", "auriga-card-tag", "draft-only-tag");
          approvePublish(matching);
          approvePublish(otherMatch);
          approvePublish(similar);
          var mvc = MockMvcBuilders.standaloneSetup(new CatalogController(catalog)).build();
          var context = SecurityContextHolder.getContext();
          context.setAuthentication(new AurigaAuthentication(actor(GENERAL)));
          try {
            var first = tagPage(mvc, 1, "card");
            var second = tagPage(mvc, 2, "card");
            var empty = tagPage(mvc, 3, "card");
            assertEquals(2, tagPage(mvc, 1, "", "中文-auriga-card-tag").path("total").asInt());
            var tags = first.path("tagOptions");
            assertTrue(tags.path("en").toString().contains("auriga-card-tag-similar"));
            assertTrue(tags.path("zh-CN").toString().contains("中文-auriga-card-tag"));
            assertFalse(tags.toString().contains("draft-only-tag"));
            assertFalse(first.path("items").get(0).has("usage"));
            assertEquals(2, first.path("total").asInt());
            assertEquals(2, second.path("total").asInt());
            assertEquals(2, empty.path("total").asInt());
            assertTrue(empty.path("items").isEmpty());
            assertEquals(
                Set.of(matching.pkg, otherMatch.pkg),
                Set.of(
                    uuid(first.path("items").get(0), "id"),
                    uuid(second.path("items").get(0), "id")));
            assertEquals(0, tagPage(mvc, 1, "unrelated").path("total").asInt());
            assertEquals(0, tagPage(mvc, 1, "draft-only").path("total").asInt());

            context.setAuthentication(new AurigaAuthentication(actor(AUTHOR)));
            var ownerPage = tagPage(mvc, 3, "");
            assertEquals(3, ownerPage.path("total").asInt());
            assertEquals(draft.pkg, uuid(tagPage(mvc, 1, "draft-only").path("items").get(0), "id"));
            var onlyDraft =
                catalog.list(
                    actor(AUTHOR),
                    null,
                    "plugin",
                    1,
                    null,
                    null,
                    1,
                    draft.value.path("manifest").path("name").asString(),
                    "name",
                    false,
                    "auriga-card-tag");
            assertEquals(draft.pkg, uuid(onlyDraft.path("items").get(0), "id"));
          } finally {
            SecurityContextHolder.clearContext();
          }
          return null;
        });
  }

  private JsonNode tagPage(MockMvc mvc, int page, String search) throws Exception {
    return tagPage(mvc, page, search, "auriga-card-tag");
  }

  private JsonNode tagPage(MockMvc mvc, int page, String search, String tag) throws Exception {
    var response =
        mvc.perform(
                get("/api/resource/v1/catalog/packages")
                    .param("kind", "plugin")
                    .param("limit", "1")
                    .param("page", String.valueOf(page))
                    .param("sort", "name")
                    .param("search", search)
                    .param("tag", tag))
            .andReturn()
            .getResponse();
    assertEquals(200, response.getStatus());
    return JSON.readTree(response.getContentAsByteArray());
  }

  @Test
  void disabledMarketPackageFiltersOnLatestVersionVisibleToEachReader() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var release = upload(false, "plugin", "published-tag");
          approvePublish(release);
          var manifest = (ObjectNode) JSON.readTree(release.manifest);
          manifest.put("version", "1.1.0");
          var plugin = (ObjectNode) manifest.path("plugin");
          var payload =
              pluginArchive(
                  plugin.path("packageName").asString(),
                  "1.1.0",
                  "package/package.json",
                  false,
                  false);
          ((ObjectNode) manifest.path("artifacts").get(0))
              .put("digest", CatalogManifest.digest(payload))
              .put("sizeBytes", payload.length);
          putBilingualMarketFields(manifest, "owner-draft-tag");
          var raw = manifest.toString().getBytes(StandardCharsets.UTF_8);
          var draft =
              catalog.upload(
                  actor(AUTHOR),
                  release.pkg,
                  uploadMetadata(raw, "1.1.0"),
                  raw,
                  List.of(new ByteArrayInputStream(payload)),
                  key(),
                  etag(catalog.detail(actor(AUTHOR), release.pkg, null, false)));
          catalog.updatePackage(
              actor(PUBLISHER),
              release.pkg,
              JSON.createObjectNode().put("enabled", false),
              key(),
              etag(catalog.detail(actor(PUBLISHER), release.pkg, null, false)));

          var mvc = MockMvcBuilders.standaloneSetup(new CatalogController(catalog)).build();
          var context = SecurityContextHolder.getContext();
          var search = manifest.path("name").asString();
          try {
            context.setAuthentication(new AurigaAuthentication(actor(AUTHOR)));
            assertEquals(0, tagPage(mvc, 1, search, "published-tag").path("total").asInt());
            var owner = tagPage(mvc, 1, search, "owner-draft-tag").path("items").get(0);
            assertEquals(draft.path("id"), owner.path("latestVersion").path("versionId"));

            context.setAuthentication(new AurigaAuthentication(actor(GENERAL)));
            assertEquals(0, tagPage(mvc, 1, search, "owner-draft-tag").path("total").asInt());
            var member = tagPage(mvc, 1, search, "published-tag").path("items").get(0);
            assertEquals(release.version, uuid(member.path("latestVersion"), "versionId"));
          } finally {
            SecurityContextHolder.clearContext();
          }
          return null;
        });
  }

  @Test
  void marketHttpValidatorsFollowTheAuthenticatedRepresentation() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false, "plugin");
          String search = u.value.path("manifest").path("name").asString();
          var mvc = MockMvcBuilders.standaloneSetup(new CatalogController(catalog)).build();
          var context = SecurityContextHolder.getContext();
          context.setAuthentication(new AurigaAuthentication(actor(GENERAL)));
          try {
            var empty = marketRequest(mvc, search, null, 200);
            assertEquals(empty, marketRequest(mvc, search, "*", 304));
            assertEquals(empty, marketRequest(mvc, search, "\"*\"", 200));
            approvePublish(u);
            var visible = marketRequest(mvc, search, empty, 200);
            assertNotEquals(empty, visible);
            assertEquals(
                visible, marketRequest(mvc, search, "\"unrelated\", " + visible.substring(2), 304));
            for (String pageMode : List.of("", "1")) {
              var request =
                  get("/api/resource/v1/catalog/packages")
                      .param("kind", "plugin")
                      .param("limit", "200")
                      .param("includeDownloadCount", "true");
              if (!pageMode.isEmpty()) request.param("page", pageMode).param("search", search);
              var counted = mvc.perform(request).andReturn().getResponse();
              assertEquals(200, counted.getStatus());
              assertTrue(
                  JSON.readTree(counted.getContentAsByteArray())
                      .path("items")
                      .valueStream()
                      .anyMatch(
                          item ->
                              item.path("id").asString().equals(u.pkg.toString())
                                  && item.path("market").path("downloadCount").asLong(-1) == 0));
            }
            var countedDetail =
                mvc.perform(
                        get("/api/resource/v1/catalog/packages/" + u.pkg)
                            .param("includeDownloadCount", "true"))
                    .andReturn()
                    .getResponse();
            assertEquals(200, countedDetail.getStatus());
            assertEquals(
                0,
                JSON.readTree(countedDetail.getContentAsByteArray())
                    .path("market")
                    .path("downloadCount")
                    .asLong(-1));

            catalog.star(
                actor(GENERAL), u.pkg, JSON.createObjectNode().put("starred", true), key());
            var starred = marketRequest(mvc, search, visible, 200);
            assertNotEquals(visible, starred);
            context.setAuthentication(new AurigaAuthentication(actor(SECURITY)));
            var otherMember = marketRequest(mvc, search, starred, 200);
            assertNotEquals(starred, otherMember);

            var d = delivery();
            var installed =
                d.select(
                    actor(SECURITY),
                    memberSelection(u, UUID.randomUUID(), "install"),
                    key(),
                    "\"0\"");
            d.report(actor(SECURITY), memberReport(installed, "applied"), key(), "\"1\"");
            assertNotEquals(otherMember, marketRequest(mvc, search, otherMember, 200));

            approvePublish(upload(false, "plugin"));
            var firstCursorPage =
                mvc.perform(
                        get("/api/resource/v1/catalog/packages")
                            .param("kind", "plugin")
                            .param("limit", "1"))
                    .andReturn()
                    .getResponse();
            assertEquals(200, firstCursorPage.getStatus());
            assertTrue(JSON.readTree(firstCursorPage.getContentAsByteArray()).has("nextCursor"));
            advance(10);
            var unchangedCursorPage =
                mvc.perform(
                        get("/api/resource/v1/catalog/packages")
                            .param("kind", "plugin")
                            .param("limit", "1")
                            .header(
                                HttpHeaders.IF_NONE_MATCH,
                                firstCursorPage.getHeader(HttpHeaders.ETAG)))
                    .andReturn()
                    .getResponse();
            assertEquals(304, unchangedCursorPage.getStatus());

            advance(50);
            var nextMinute =
                mvc.perform(
                        get("/api/resource/v1/catalog/packages")
                            .param("kind", "plugin")
                            .param("limit", "1")
                            .header(
                                HttpHeaders.IF_NONE_MATCH,
                                firstCursorPage.getHeader(HttpHeaders.ETAG)))
                    .andReturn()
                    .getResponse();
            assertEquals(200, nextMinute.getStatus());
            assertNotEquals(
                firstCursorPage.getHeader(HttpHeaders.ETAG),
                nextMinute.getHeader(HttpHeaders.ETAG));
            String cursor =
                JSON.readTree(firstCursorPage.getContentAsByteArray())
                    .path("nextCursor")
                    .asString();
            advance(839);
            assertFalse(
                catalog
                    .list(actor(SECURITY), null, "plugin", 1, cursor, null, null, null, null)
                    .path("items")
                    .isEmpty());
            advance(1);
            var expired =
                assertThrows(
                    AurigaException.class,
                    () ->
                        catalog.list(
                            actor(SECURITY), null, "plugin", 1, cursor, null, null, null, null));
            assertEquals(CommonErrors.VALIDATION_FAILED, expired.errorCode());

            UUID otherTenant = UUID.randomUUID();
            context.setAuthentication(new AurigaAuthentication(actor(GENERAL, otherTenant)));
            assertNotEquals(
                empty,
                TenantContext.call(otherTenant, () -> marketRequest(mvc, search, empty, 200)));
          } finally {
            SecurityContextHolder.clearContext();
          }
          return null;
        });
  }

  private String marketRequest(MockMvc mvc, String search, String validator, int status)
      throws Exception {
    var request =
        get("/api/resource/v1/catalog/packages").param("page", "1").param("search", search);
    if (validator != null) request.header(HttpHeaders.IF_NONE_MATCH, validator);
    var response = mvc.perform(request).andReturn().getResponse();
    assertEquals(status, response.getStatus());
    assertEquals("no-store", response.getHeader(HttpHeaders.CACHE_CONTROL));
    var etag = response.getHeader(HttpHeaders.ETAG);
    assertNotNull(etag);
    assertTrue(etag.startsWith("W/\""));
    if (status == 304) assertEquals(0, response.getContentAsByteArray().length);
    return etag;
  }

  private static ObjectNode uploadMetadata(byte[] raw, String version) {
    return JSON.createObjectNode()
        .put("version", version)
        .put("expectedDigest", CatalogManifest.digest(raw));
  }

  private static void putBilingualMarketFields(ObjectNode manifest, String... tags) {
    var localizedTags = manifest.putObject("localizedTags");
    var english = localizedTags.putArray("en");
    var chinese = localizedTags.putArray("zh-CN");
    for (String tag : tags.length == 0 ? new String[] {"Example"} : tags) {
      english.add(tag);
      chinese.add("中文-" + tag);
    }
    manifest.putObject("usage").put("en", "Use as an example.").put("zh-CN", "用作示例。");
  }

  Upload upload(boolean command) throws Exception {
    return upload(command, "skill");
  }

  Upload upload(boolean command, String kind, String... tags) throws Exception {
    return upload(actor(AUTHOR), command, kind, tags);
  }

  private Upload upload(AurigaPrincipal author, boolean command, String kind, String... tags)
      throws Exception {
    JsonNode p =
        kind.equals("skill")
            ? create(author)
            : catalog.create(
                author,
                JSON.createObjectNode()
                    .put("kind", "plugin")
                    .put("name", "plugin-" + key())
                    .put("visibility", "tenant"),
                key(),
                "\"0\"");
    String name = p.path("name").asString();
    byte[] bytes =
        archive(
            name,
            "Example",
            command ? "Run curl https://example.com" : "Reference documentation only.",
            "SKILL.md");
    var manifest =
        JSON.createObjectNode()
            .put("schemaVersion", 1)
            .put("kind", "skill")
            .put("name", name)
            .put("version", "1.0.0")
            .put("license", "MIT");
    String summary = kind.equals("npm-plugin") ? "pack validation fixture" : "Example";
    manifest.putObject("displayName").put("en", summary).put("zh-CN", "示例");
    manifest.putObject("description").put("en", summary).put("zh-CN", "示例");
    manifest.set("author", JSON.createObjectNode().put("displayName", "Example"));
    var permission = JSON.createObjectNode();
    permission.putArray("tools");
    permission.putArray("outboundHosts");
    permission.putArray("dataAccess");
    manifest.set("permissions", permission);
    manifest.putArray("runtimes");
    manifest.set(
        "skill",
        JSON.createObjectNode()
            .put("entry", "SKILL.md")
            .put("contentProfile", "text-only")
            .put("dshVersionRange", "*"));
    manifest.set(
        "signature", JSON.createObjectNode().put("mode", "detached").put("algorithm", "Ed25519"));
    manifest
        .putArray("artifacts")
        .add(
            JSON.createObjectNode()
                .put("id", "payload")
                .put("role", "payload")
                .put("digest", CatalogManifest.digest(bytes))
                .put("sizeBytes", bytes.length)
                .put("mediaType", "application/gzip")
                .put("os", "any")
                .put("arch", "any"));
    if (!kind.equals("skill")) {
      bytes =
          kind.equals("npm-plugin")
              ? getClass()
                  .getResourceAsStream("/plugin/example-dsh-plugin-1.0.0.tgz")
                  .readAllBytes()
              : pluginArchive("@example/" + name, "1.0.0", "package/package.json", false, false);
      manifest.put("kind", "plugin");
      manifest.remove("skill");
      manifest.set(
          "plugin",
          JSON.createObjectNode()
              .put(
                  "packageName",
                  kind.equals("npm-plugin") ? "@example/dsh-plugin" : "@example/" + name)
              .put("dshVersionRange", "*"));
      if (tags.length != 0) {
        var tagArray = ((ObjectNode) manifest.path("plugin")).putArray("tags");
        for (String tag : tags) tagArray.add(tag);
      }
      var artifact = (ObjectNode) manifest.path("artifacts").get(0);
      artifact.put("digest", CatalogManifest.digest(bytes)).put("sizeBytes", bytes.length);
    }
    putBilingualMarketFields(manifest, tags);
    byte[] raw = (" \n" + manifest + "\n").getBytes(StandardCharsets.UTF_8);
    UUID id = UUID.fromString(p.path("id").asString());
    var value =
        catalog.upload(
            author,
            id,
            uploadMetadata(raw, "1.0.0"),
            raw,
            List.of(new ByteArrayInputStream(bytes)),
            key(),
            etag(p));
    return new Upload(id, UUID.fromString(value.path("id").asString()), value, raw, bytes);
  }

  static byte[] archive(String name, String description, String content, String path)
      throws Exception {
    var out = new ByteArrayOutputStream();
    try (var gzip = new java.util.zip.GZIPOutputStream(out);
        var tar = new TarArchiveOutputStream(gzip)) {
      byte[] text =
          ("---\nname: " + name + "\ndescription: " + description + "\n---\n" + content + "\n")
              .getBytes(StandardCharsets.UTF_8);
      var e = new TarArchiveEntry(path);
      e.setMode(0644);
      e.setSize(text.length);
      tar.putArchiveEntry(e);
      tar.write(text);
      tar.closeArchiveEntry();
    }
    return out.toByteArray();
  }

  static byte[] pluginArchive(
      String name, String version, String path, boolean link, boolean script) throws Exception {
    var out = new ByteArrayOutputStream();
    try (var gzip = new java.util.zip.GZIPOutputStream(out);
        var tar = new TarArchiveOutputStream(gzip)) {
      var pkg = JSON.createObjectNode().put("name", name).put("version", version);
      pkg.putObject("dsh").putObject("bundle").put("patch", "./patch.js");
      if (script) pkg.set("scripts", JSON.createObjectNode().put("postinstall", "node install.js"));
      byte[] content = pkg.toString().getBytes(StandardCharsets.UTF_8);
      var entry =
          new TarArchiveEntry(path, link ? TarConstants.LF_SYMLINK : TarConstants.LF_NORMAL);
      entry.setMode(0644);
      if (link) entry.setLinkName("../../outside");
      entry.setSize(link ? 0 : content.length);
      tar.putArchiveEntry(entry);
      if (!link) tar.write(content);
      tar.closeArchiveEntry();
      var patch = new TarArchiveEntry("package/patch.js");
      byte[] patchBytes = "export default {};".getBytes(StandardCharsets.UTF_8);
      patch.setMode(0644);
      patch.setSize(patchBytes.length);
      tar.putArchiveEntry(patch);
      tar.write(patchBytes);
      tar.closeArchiveEntry();
    }
    return out.toByteArray();
  }

  @Test
  void acceptsActualNpmPackOutput() throws Exception {
    TenantContext.run(
        TENANT,
        () -> {
          try {
            assertEquals(
                "r1",
                upload(false, "npm-plugin").value.path("risk").path("minimumLevel").asString());
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @Test
  void pluginUploadRejectsIdentityMismatchPathsLinksScriptsAndCompressedLimit() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          try {
            var u = upload(false, "plugin");
            assertEquals("r1", u.value.path("risk").path("minimumLevel").asString());
            assertEquals(1, u.value.path("risk").path("requiredReviewers").asInt());
            String npmName = u.value.path("manifest").path("plugin").path("packageName").asString();
            for (byte[] payload :
                List.of(
                    pluginArchive("other", "1.0.0", "package/package.json", false, false),
                    pluginArchive(npmName, "2.0.0", "package/package.json", false, false),
                    pluginArchive(npmName, "1.0.0", "package.json", false, false),
                    pluginArchive(npmName, "1.0.0", "../package/package.json", false, false),
                    pluginArchive(npmName, "1.0.0", "package/package.json", true, false),
                    pluginArchive(npmName, "1.0.0", "package/package.json", false, true))) {
              var m = (ObjectNode) JSON.readTree(u.manifest);
              ((ObjectNode) m.path("artifacts").get(0))
                  .put("digest", CatalogManifest.digest(payload))
                  .put("sizeBytes", payload.length);
              byte[] raw = m.toString().getBytes(StandardCharsets.UTF_8);
              assertError(
                  CommonErrors.VALIDATION_FAILED,
                  () ->
                      catalog.upload(
                          actor(AUTHOR),
                          u.pkg,
                          uploadMetadata(raw, "1.0.0"),
                          raw,
                          List.of(new ByteArrayInputStream(payload)),
                          key(),
                          "\"2\""));
            }
            var m = (ObjectNode) JSON.readTree(u.manifest);
            ((ObjectNode) m.path("artifacts").get(0)).put("sizeBytes", 536870913);
            byte[] raw = m.toString().getBytes(StandardCharsets.UTF_8);
            assertError(
                CommonErrors.VALIDATION_FAILED,
                () ->
                    CatalogManifest.parse(
                        raw, m.path("name").asString(), "1.0.0", CatalogManifest.digest(raw)));
            return null;
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  static byte[] pluginBudgetArchive(boolean manyEntries, String name) throws Exception {
    var out = new ByteArrayOutputStream();
    var params = new org.apache.commons.compress.compressors.gzip.GzipParameters();
    params.setCompressionLevel(manyEntries ? 0 : 1);
    try (var gzip =
            new org.apache.commons.compress.compressors.gzip.GzipCompressorOutputStream(
                out, params);
        var tar = new TarArchiveOutputStream(gzip)) {
      byte[] pkg =
          JSON.createObjectNode()
              .put("name", name)
              .put("version", "1.0.0")
              .toString()
              .getBytes(StandardCharsets.UTF_8);
      var json = new TarArchiveEntry("package/package.json");
      json.setSize(pkg.length);
      tar.putArchiveEntry(json);
      tar.write(pkg);
      tar.closeArchiveEntry();
      if (manyEntries) {
        for (int i = 0; i < 4096; i++) {
          var entry = new TarArchiveEntry("package/file-" + i);
          entry.setSize(0);
          tar.putArchiveEntry(entry);
          tar.closeArchiveEntry();
        }
      } else {
        var entry = new TarArchiveEntry("package/large.js");
        entry.setSize(536870913L);
        tar.putArchiveEntry(entry);
        byte[] noise = new byte[4 * 1024 * 1024];
        new Random(17).nextBytes(noise);
        tar.write(noise);
        byte[] zeros = new byte[65536];
        for (long remaining = entry.getSize() - noise.length; remaining > 0; ) {
          int n = (int) Math.min(remaining, zeros.length);
          tar.write(zeros, 0, n);
          remaining -= n;
        }
        tar.closeArchiveEntry();
      }
    }
    return out.toByteArray();
  }

  @Test
  void pluginArchiveBudgetsAreEnforcedBeforeVersionInsert() throws Exception {
    TenantContext.run(
        TENANT,
        () -> {
          try {
            var u = upload(false, "plugin");
            for (byte[] payload :
                List.of(
                    pluginBudgetArchive(
                        true,
                        u.value.path("manifest").path("plugin").path("packageName").asString()),
                    pluginBudgetArchive(
                        false,
                        u.value.path("manifest").path("plugin").path("packageName").asString()))) {
              var m = (ObjectNode) JSON.readTree(u.manifest);
              ((ObjectNode) m.path("artifacts").get(0))
                  .put("digest", CatalogManifest.digest(payload))
                  .put("sizeBytes", payload.length);
              byte[] raw = m.toString().getBytes(StandardCharsets.UTF_8);
              assertError(
                  CommonErrors.VALIDATION_FAILED,
                  () ->
                      catalog.upload(
                          actor(AUTHOR),
                          u.pkg,
                          uploadMetadata(raw, "1.0.0"),
                          raw,
                          List.of(new ByteArrayInputStream(payload)),
                          key(),
                          "\"2\""));
            }
            var oversized =
                new InputStream() {
                  long remaining = 536870913;

                  public int read() {
                    return remaining-- > 0 ? 0 : -1;
                  }

                  public int read(byte[] bytes, int offset, int length) {
                    if (remaining == 0) return -1;
                    int n = (int) Math.min(remaining, length);
                    Arrays.fill(bytes, offset, offset + n, (byte) 0);
                    remaining -= n;
                    return n;
                  }
                };
            assertError(
                CommonErrors.VALIDATION_FAILED,
                () ->
                    catalog.upload(
                        actor(AUTHOR),
                        u.pkg,
                        uploadMetadata(u.manifest, "1.0.0"),
                        u.manifest,
                        List.of(oversized),
                        key(),
                        "\"2\""));
            assertEquals(
                1,
                catalog.list(actor(AUTHOR), u.pkg, "plugin", 50, null, null).path("items").size());
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  JsonNode submit(Upload u) {
    return catalog.submit(actor(AUTHOR), u.pkg, u.version, reason(), key(), etag(u.value));
  }

  JsonNode decide(JsonNode review, UUID reviewer, String role) {
    var v = review.path("version");
    return catalog.decide(
        actor(reviewer),
        UUID.fromString(review.path("reviewId").asString()),
        JSON.createObjectNode()
            .put("decision", "approve")
            .put("reason", "checked")
            .put("role", role)
            .put("versionRevision", v.path("revision").asLong())
            .put("digest", v.path("digest").asString()),
        key(),
        etag(review));
  }

  JsonNode publish(Upload u, JsonNode review) {
    var published =
        catalog.publish(
            actor(PUBLISHER), u.pkg, u.version, reason(), key(), etag(review.path("version")));
    var envelope = (ObjectNode) published.path("resourceEnvelope").deepCopy();
    String encoded = envelope.path("signature").path("value").asString();
    envelope.remove("signature");
    assertTrue(
        assertDoesNotThrow(
            () -> {
              var verifier = Signature.getInstance("Ed25519");
              verifier.initVerify(releaseKey.getPublic());
              verifier.update(ResourceSigning.canonical(envelope).getBytes(StandardCharsets.UTF_8));
              return verifier.verify(Base64.getUrlDecoder().decode(encoded));
            }));
    assertEquals(2, envelope.path("schemaVersion").asInt());
    assertEquals(
        CatalogManifest.digest(u.manifest),
        envelope.path("statement").path("manifestDigest").asString());
    assertEquals(
        List.of(CatalogManifest.digest(u.payload)),
        JSON.convertValue(envelope.path("statement").path("artifactDigests"), List.class));
    return published;
  }

  private boolean catalogContains(
      AurigaPrincipal reader,
      String kind,
      UUID id,
      int limit,
      boolean numbered,
      boolean includeArchived) {
    String cursor = null;
    var seen = new HashSet<String>();
    for (int page = 1; ; page++) {
      var result =
          catalog.list(
              reader,
              null,
              kind,
              limit,
              cursor,
              null,
              numbered ? page : null,
              null,
              null,
              includeArchived);
      if (result.path("items").valueStream().anyMatch(item -> id.equals(uuid(item, "id"))))
        return true;
      if (numbered) {
        if ((long) page * limit >= result.path("total").asLong()) return false;
      } else {
        if (!result.has("nextCursor")) return false;
        cursor = result.path("nextCursor").asString();
        assertTrue(seen.add(cursor), "Catalog cursor did not advance");
      }
    }
  }

  @Test
  void unpublishedUploadsAreOwnerOnlyInBothCatalogListsAndDirectDetail() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          try {
            var u = upload(false);
            submit(u);
            for (boolean numbered : List.of(false, true)) {
              assertTrue(catalogContains(actor(AUTHOR), "skill", u.pkg, 200, numbered, false));
              assertFalse(catalogContains(actor(GENERAL), "skill", u.pkg, 200, numbered, false));
            }
            assertThrows(AurigaException.class, () -> catalog.packageDetail(actor(GENERAL), u.pkg));
            assertThrows(
                AurigaException.class,
                () -> catalog.detail(actor(GENERAL), u.pkg, u.version, false));
            var own = catalog.packageDetail(actor(AUTHOR), u.pkg);
            assertEquals("pending_review", own.path("latestVersion").path("state").asString());
            var latestDescription = own.path("latestVersion").path("description");
            assertTrue(
                latestDescription.isObject()
                    && latestDescription.path("en").isTextual()
                    && !latestDescription.path("en").asString().isBlank());
            assertEquals(
                u.version.toString(), own.path("latestVersion").path("versionId").asString());
            var review =
                catalog.reviewDetail(
                    actor(GENERAL),
                    uuid(catalog.detail(actor(AUTHOR), u.pkg, u.version, false), "reviewId"));
            publish(u, decide(review, GENERAL, "general"));
            assertEquals(
                u.pkg.toString(),
                catalog.packageDetail(actor(GENERAL), u.pkg).path("id").asString());
            return null;
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @Test
  void rawBytesR1PublicationOutboxAndWriteRollback() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          try {
            var u = upload(false);
            assertEquals("r1", u.value.path("risk").path("minimumLevel").asString());
            assertArrayEquals(
                u.manifest,
                catalog.download(actor(AUTHOR), u.pkg, u.version, null, false).readAllBytes());
            var review = decide(submit(u), GENERAL, "general");
            assertEquals("approved", review.path("status").asString());
            var published = publish(u, review);
            assertEquals(review.path("reviewId"), published.path("reviewId"));
            assertEquals(
                review.path("reviewId"),
                catalog.detail(actor(AUTHOR), u.pkg, u.version, false).path("reviewId"));
            assertEquals("published", published.path("state").asString());
            assertEquals(
                CatalogManifest.digest(u.manifest),
                published
                    .path("resourceEnvelope")
                    .path("statement")
                    .path("manifestDigest")
                    .asString());
            assertEquals(
                List.of(CatalogManifest.digest(u.payload)),
                JSON.convertValue(
                    published.path("resourceEnvelope").path("statement").path("artifactDigests"),
                    List.class));
            assertEquals(
                1,
                tx.read(
                    () ->
                        db.rows(
                                "SELECT id FROM resource.outbox_event WHERE tenant_id=:tenant AND event_type='resource.catalog_version_published' AND subject_key=:p",
                                db.args("p", u.pkg.toString()))
                            .size()));
            assertError(
                CommonErrors.PRECONDITION_FAILED,
                () ->
                    catalog.upload(
                        actor(AUTHOR),
                        u.pkg,
                        uploadMetadata(u.manifest, "1.0.0"),
                        u.manifest,
                        List.of(new ByteArrayInputStream(u.payload)),
                        key(),
                        "\"1\""));
            enabled.set(false);
            assertError(CommonErrors.UNAVAILABLE, this::create);
            assertEquals(
                "published",
                catalog.detail(actor(AUTHOR), u.pkg, u.version, false).path("state").asString());
            assertArrayEquals(
                u.payload,
                catalog
                    .download(actor(GENERAL), u.pkg, u.version, "payload", false)
                    .readAllBytes());
            return null;
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  private JsonNode queuedReview(String kind, UUID id) {
    return queuedReview(actor(GENERAL), kind, id);
  }

  private JsonNode queuedReview(AurigaPrincipal reviewer, String kind, UUID id) {
    String cursor = null;
    do {
      var page = catalog.list(reviewer, null, kind, 50, cursor, "review");
      for (var item : page.path("items")) {
        if (id.equals(uuid(item, "reviewId"))) return item;
      }
      cursor = page.path("nextCursor").asString(null);
    } while (cursor != null);
    return null;
  }

  @ParameterizedTest
  @ValueSource(strings = {"skill", "plugin"})
  void approvedVersionRemainsInReviewQueueUntilPublished(String kind) {
    TenantContext.call(
        TENANT,
        () -> {
          try {
            var u = upload(false, kind);
            var id = uuid(submit(u), "reviewId");
            var pending = queuedReview(kind, id);
            assertEquals("pending", pending.path("status").asString());
            decide(pending, GENERAL, "general");
            if (kind.equals("plugin")) decide(queuedReview(kind, id), SECURITY, "security");
            var approved = queuedReview(kind, id);
            assertNotNull(approved);
            assertEquals("approved", approved.path("status").asString());
            publish(u, approved);
            assertNull(queuedReview(kind, id));
            return null;
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @ParameterizedTest
  @ValueSource(strings = {"skill", "plugin"})
  void r2DistinctReviewersQualificationRevokedBeforePublication(String kind) throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          try {
            var u = upload(true, kind);
            assertEquals("r1", u.value.path("risk").path("minimumLevel").asString());
            var review = submit(u);
            JsonNode initial = review;
            assertError(CommonErrors.FORBIDDEN, () -> decide(initial, AUTHOR, "general"));
            assertError(CommonErrors.FORBIDDEN, () -> decide(initial, GENERAL, "security"));
            // Manually raise to r2 to exercise reserved R2/R3 quorum (auto floors deferred).
            var version = review.path("version");
            review =
                catalog.decide(
                    actor(SECURITY),
                    UUID.fromString(review.path("reviewId").asString()),
                    JSON.createObjectNode()
                        .put("decision", "approve")
                        .put("role", "security")
                        .put("reason", "raise for quorum coverage")
                        .put("digest", version.path("digest").asString())
                        .put("versionRevision", version.path("revision").asLong())
                        .put("riskLevel", "r2"),
                    key(),
                    etag(review));
            assertEquals("r2", review.path("version").path("risk").path("level").asString());
            assertEquals("pending", review.path("status").asString());
            review = decide(review, SECURITY, "security");
            assertEquals("pending", review.path("status").asString());
            review = decide(review, SECURITY, "security");
            assertEquals("pending", review.path("status").asString());
            review = decide(review, GENERAL, "general");
            assertEquals("approved", review.path("status").asString());
            security.remove(SECURITY);
            JsonNode approved = review;
            assertError(
                auriga.common.error.ErrorCode.of(
                    "resource.review_required", 409, io.grpc.Status.Code.FAILED_PRECONDITION),
                () -> publish(u, approved));
            security.add(SECURITY);
            assertEquals("published", publish(u, review).path("state").asString());
            return null;
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @Test
  void tenantIsolationIdempotencyAndLegacyIdSeparation() {
    TenantContext.run(
        TENANT,
        () -> {
          var body =
              JSON.createObjectNode()
                  .put("kind", "skill")
                  .put("name", "skill-" + key())
                  .put("visibility", "tenant");
          String key = key();
          var p = catalog.create(actor(AUTHOR), body, key, "\"0\"");
          assertEquals(
              ResourceSigning.canonical(p),
              ResourceSigning.canonical(catalog.create(actor(AUTHOR), body, key, "\"0\"")));
          assertError(
              CommonErrors.CONFLICT,
              () ->
                  catalog.create(
                      actor(AUTHOR), body.deepCopy().put("visibility", "members"), key, "\"0\""));
          assertError(
              CommonErrors.VALIDATION_FAILED,
              () ->
                  catalog.create(
                      actor(AUTHOR), body.deepCopy().put("kind", "tool"), key(), "\"0\""));
          UUID legacyId = UuidV7.next();
          tx.write(
              () ->
                  db.update(
                      "INSERT INTO resource.resource_package(id,tenant_id,owner_id,name,level,visibility,enabled,revision,created_at) VALUES(:id,:tenant,:o,'@example/plugin','l4','private',false,1,now())",
                      db.args("id", legacyId, "o", AUTHOR)));
          assertError(
              CommonErrors.NOT_FOUND, () -> catalog.detail(actor(AUTHOR), legacyId, null, false));
          assertEquals(
              1,
              tx.read(
                  () ->
                      db.rows(
                              "SELECT * FROM resource.catalog_plugin_projection WHERE tenant_id=:tenant AND package_id=:id",
                              db.args("id", legacyId))
                          .size()));
          UUID other = UUID.randomUUID();
          TenantContext.run(
              other,
              () ->
                  assertEquals(
                      0,
                      tx.read(
                          () ->
                              db.rows(
                                      "SELECT * FROM resource.catalog_package WHERE id=:id",
                                      db.args("id", UUID.fromString(p.path("id").asString())))
                                  .size())));
        });
  }

  @Test
  void rejectsPathAndNetworkSemantics() {
    for (String path :
        List.of(
            "a//b",
            "a/../b",
            "a./b",
            "a /b",
            "CON.txt",
            "COM¹",
            "LPT².txt",
            "COM³",
            "/absolute",
            "a\\b")) assertError(CommonErrors.VALIDATION_FAILED, () -> CatalogManifest.path(path));
    for (String host :
        List.of(
            "https://example.com",
            "example.com:80",
            "x@example.com",
            "*.example.com",
            "EXAMPLE.com",
            "01.2.3.4"))
      assertError(CommonErrors.VALIDATION_FAILED, () -> CatalogManifest.host(host));
    CatalogManifest.host("127.0.0.1");
    CatalogManifest.host("example.com");
    CatalogManifest.url("http://192.0.2.1/path");
    for (String url : List.of("https://u:p@example.com", "https://example.com/?token=secret"))
      assertError(CommonErrors.VALIDATION_FAILED, () -> CatalogManifest.url(url));
  }

  @Test
  void desktopGovernanceChecksOverlappingMembersEvenWithoutInstallAccess() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false, "plugin");
          approvePublish(u);
          var admin = actor(PUBLISHER);
          var acl = catalog.installAccess();
          var deny = JSON.createObjectNode().put("scope", "selected").put("requestable", false);
          deny.putArray("memberIds");
          deny.putArray("groupIds");
          acl.put(admin, u.pkg, deny, key(), etag(acl.policy(admin, u.pkg)));
          var d = delivery().desktop();
          UUID a = UUID.randomUUID(), b = UUID.randomUUID();
          knownGroups.addAll(Set.of(a, b));
          groups.put(GENERAL, Set.of(a, b));
          groups.put(PUBLISHER, Set.of(a));
          tx.write(
              () ->
                  db.update(
                      "UPDATE resource.catalog_package SET visibility='groups',group_ids=CAST(:groups AS uuid[]) WHERE tenant_id=:tenant AND id=:p",
                      db.args("p", u.pkg, "groups", "{" + a + "}")));
          var rule =
              JSON.createObjectNode()
                  .put("packageId", u.pkg.toString())
                  .put("scope", "group")
                  .put("targetId", a.toString())
                  .put("installationMode", "required")
                  .put("versionPolicy", "latest_compatible");
          var initial = d.create(admin, rule, key(), "\"0\"");
          groups.remove(PUBLISHER);
          assertTrue(
              d.list(admin, 200, null, "group", "required")
                  .path("items")
                  .toString()
                  .contains(initial.path("id").asString()));
          var other =
              rule.deepCopy()
                  .put("targetId", b.toString())
                  .put("versionPolicy", "fixed")
                  .put("versionId", u.version.toString());
          var request = JSON.createObjectNode();
          request.set("rule", other);
          request.putArray("memberIds").add(GENERAL.toString());
          assertEquals(
              "conflict",
              d.preview(admin, request, key(), "\"0\"")
                  .path("items")
                  .get(0)
                  .path("status")
                  .asString());
          assertError(CommonErrors.CONFLICT, () -> d.create(admin, other, key(), "\"0\""));
          var individual =
              other.deepCopy().put("scope", "member").put("targetId", GENERAL.toString());
          assertError(CommonErrors.CONFLICT, () -> d.create(admin, individual, key(), "\"0\""));
          d.remove(admin, uuid(initial, "id"), key(), "\"1\"");
          var replacement = d.create(admin, individual, key(), "\"0\"");
          assertError(CommonErrors.CONFLICT, () -> d.create(admin, rule, key(), "\"0\""));
          d.remove(admin, uuid(replacement, "id"), key(), "\"1\"");
          return null;
        });
  }

  private void checkLocalRunResults(
      DesktopAssignments desktop,
      AurigaPrincipal user,
      ObjectNode batch,
      java.util.function.Supplier<JsonNode> observed) {
    var local = batch.deepCopy();
    var item = (ObjectNode) local.path("items").get(0);
    var before = observed.get();
    for (String status : List.of("local_development", "local_newer")) {
      local.put("runId", UUID.randomUUID().toString());
      item.put("status", status).remove("enabled");
      assertError(
          CommonErrors.VALIDATION_FAILED, () -> desktop.results(user, local, key(), "\"0\""));
      item.put("enabled", "false");
      assertError(
          CommonErrors.VALIDATION_FAILED, () -> desktop.results(user, local, key(), "\"0\""));
      boolean enabled = status.equals("local_newer");
      item.put("enabled", enabled).remove("version");
      assertError(
          CommonErrors.VALIDATION_FAILED, () -> desktop.results(user, local, key(), "\"0\""));
      item.put("version", "not-a-version");
      assertError(
          CommonErrors.VALIDATION_FAILED, () -> desktop.results(user, local, key(), "\"0\""));
      var version = enabled ? "3.0.0" : "0.9.0-dev.2";
      item.put("version", version);
      desktop.results(user, local, key(), "\"0\"");
      var device = observed.get();
      var last = device.path("lastRun");
      assertEquals(status, last.path("status").asString());
      assertEquals(version, last.path("version").asString());
      assertTrue(last.path("enabled").isBoolean());
      assertEquals(enabled, last.path("enabled").asBoolean());
      for (String field : List.of("status", "targetVersion", "state", "version", "updatedAt"))
        assertEquals(before.path(field), device.path(field));
    }
    item.put("status", "applied");
    assertError(CommonErrors.VALIDATION_FAILED, () -> desktop.results(user, local, key(), "\"0\""));
  }

  @Test
  void desktopUpgradeFailurePreservesObservationAndFirstRequestUsesCompatibleRelease()
      throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var first = upload(false, "plugin");
          approvePublish(first);
          var admin = actor(PUBLISHER);
          var id = UUID.randomUUID();
          desktops.add(id.toString());
          var user =
              catalogPrincipal(GENERAL, TokenContext.DEVICE, id, Set.of(ResourceAccess.READ));
          var d = delivery();
          var desktop = d.desktop();
          var env =
              JSON.createObjectNode()
                  .put("clientId", id.toString())
                  .put("os", "windows")
                  .put("arch", "x64")
                  .put("nodeVersion", "24.22.3")
                  .put("dshVersion", "2.0.0")
                  .put("supportsAutoInstall", false);
          var rule =
              JSON.createObjectNode()
                  .put("packageId", first.pkg.toString())
                  .put("scope", "member")
                  .put("targetId", GENERAL.toString())
                  .put("installationMode", "required")
                  .put("versionPolicy", "latest_compatible");
          var created = desktop.create(admin, rule, key(), "\"0\"");
          var preview = JSON.createObjectNode();
          preview.set("rule", rule);
          preview.putArray("memberIds").add(GENERAL.toString());
          java.util.function.Supplier<JsonNode> observed =
              () -> {
                for (var device :
                    desktop
                        .preview(admin, preview, key(), "\"0\"")
                        .path("items")
                        .get(0)
                        .path("devices"))
                  if (device.path("clientId").asString().equals(id.toString())) return device;
                throw new AssertionError("Device missing from preview");
              };
          java.util.function.Supplier<JsonNode> plan =
              () -> {
                for (var item : desktop.plan(user, env, key(), "\"0\"").path("items"))
                  if (item.path("packageId").asString().equals(first.pkg.toString())) return item;
                throw new AssertionError("Missing desktop target");
              };
          var unsupported = plan.get();
          assertEquals("unsupported", unsupported.path("status").asString());
          assertFalse(unsupported.has("identity"));
          assertFalse(unsupported.has("planId"));
          assertFalse(observed.get().path("supportsAutoInstall").asBoolean(true));
          assertEquals("unsupported", observed.get().path("status").asString());
          env.put("supportsAutoInstall", true);
          var installed =
              d.select(
                  user,
                  choose(id, first, "install")
                      .put("desktopPlanId", plan.get().path("planId").asString()),
                  key(),
                  "\"0\"");
          d.report(user, memberReport(installed, "applied"), key(), "\"1\"");
          var original = observed.get();
          assertTrue(original.path("supportsAutoInstall").asBoolean());
          assertTrue(original.has("updatedAt"));
          advance(5);
          var manifest = (ObjectNode) first.value.path("manifest").deepCopy();
          manifest.put("version", "2.0.0");
          var plugin = (ObjectNode) manifest.path("plugin");
          plugin.put("dshVersionRange", ">=2.0.0");
          var bytes =
              pluginArchive(
                  plugin.path("packageName").asString(),
                  "2.0.0",
                  "package/package.json",
                  false,
                  false);
          ((ObjectNode) manifest.path("artifacts").get(0))
              .put("digest", CatalogManifest.digest(bytes))
              .put("sizeBytes", bytes.length);
          var raw = manifest.toString().getBytes(StandardCharsets.UTF_8);
          var uploaded =
              catalog.upload(
                  actor(AUTHOR),
                  first.pkg,
                  uploadMetadata(raw, "2.0.0"),
                  raw,
                  List.of(new ByteArrayInputStream(bytes)),
                  key(),
                  etag(catalog.detail(actor(AUTHOR), first.pkg, null, false)));
          var next = new Upload(first.pkg, uuid(uploaded, "id"), uploaded, raw, bytes);
          approvePublish(next);
          var upgrade =
              d.select(
                  user,
                  choose(id, next, "install")
                      .put("desktopPlanId", plan.get().path("planId").asString()),
                  key(),
                  "\"1\"");
          d.report(user, memberReport(upgrade, "pending_restart"), key(), "\"2\"");
          d.report(
              user,
              memberReport(upgrade, "failed").put("errorCode", "verification_failed"),
              key(),
              "\"2\"");
          var batch =
              JSON.createObjectNode()
                  .put("clientId", id.toString())
                  .put("runId", UUID.randomUUID().toString());
          batch
              .putArray("items")
              .addObject()
              .put("packageId", first.pkg.toString())
              .put("status", "failed")
              .put("version", "2.0.0");
          checkLocalRunResults(desktop, user, batch, observed);
          desktop.results(user, batch, key(), "\"0\"");
          var after = observed.get();
          assertFalse(after.path("lastRun").has("enabled"));
          assertEquals("failed", after.path("lastRun").path("status").asString());
          assertEquals("2.0.0", after.path("lastRun").path("version").asString());
          assertEquals("applied", after.path("state").asString());
          assertEquals("1.0.0", after.path("version").asString());
          assertEquals(original.path("updatedAt"), after.path("updatedAt"));
          env.put("dshVersion", "1.8.0");
          var sibling = upload(false, "plugin");
          approvePublish(sibling);
          var parallel =
              desktop.create(
                  admin, rule.deepCopy().put("packageId", sibling.pkg.toString()), key(), "\"0\"");
          var legacyItems = desktop.plan(user, env, key(), "\"0\"").path("items");
          assertEquals(2, legacyItems.size());
          for (var item : legacyItems) {
            if (item.path("packageId").asString().equals(first.pkg.toString())) {
              assertEquals("conflict", item.path("status").asString());
              assertFalse(item.has("identity") || item.has("planId"));
            } else {
              assertEquals("ready", item.path("status").asString());
              assertTrue(item.has("planId"));
            }
          }
          desktop.remove(admin, uuid(parallel, "id"), key(), "\"1\"");
          env.put("supportsNoDowngrade", true);
          var older = plan.get();
          assertEquals("no_downgrade", older.path("status").asString());
          assertFalse(older.has("planId"));
          assertEquals(
              first.version.toString(), older.path("identity").path("versionId").asString());
          assertEquals("1.0.0", observed.get().path("targetVersion").asString());
          env.put("dshVersion", "2.0.0");
          desktop.remove(admin, uuid(created, "id"), key(), "\"1\"");
          var acl = catalog.installAccess();
          var restricted =
              JSON.createObjectNode().put("scope", "selected").put("requestable", true);
          restricted.putArray("groupIds");
          restricted.putArray("memberIds");
          acl.put(admin, first.pkg, restricted, key(), etag(acl.policy(admin, first.pkg)));
          var other = UUID.randomUUID();
          desktops.add(other.toString());
          var applicant =
              catalogPrincipal(GENERAL, TokenContext.DEVICE, other, Set.of(ResourceAccess.READ));
          var manual =
              env.deepCopy()
                  .put("clientId", other.toString())
                  .put("dshVersion", "1.8.0")
                  .put("supportsAutoInstall", false);
          manual.putArray("packageIds").add(first.pkg.toString());
          var target = desktop.plan(applicant, manual, key(), "\"0\"").path("items").get(0);
          assertEquals("approval_required", target.path("status").asString());
          assertEquals("requestable", target.path("approvalState").asString());
          assertEquals(first.version.toString(), target.path("approvalVersionId").asString());
          assertFalse(target.has("identity") || target.has("planId") || target.has("manifest"));
          var application =
              acl.request(
                  applicant,
                  first.pkg,
                  JSON.createObjectNode()
                      .put("reason", "use")
                      .put("versionId", target.path("approvalVersionId").asString()),
                  key());
          assertEquals(first.version.toString(), application.path("versionId").asString());
          assertEquals(
              "pending",
              desktop
                  .plan(applicant, manual, key(), "\"0\"")
                  .path("items")
                  .get(0)
                  .path("approvalState")
                  .asString());
          return null;
        });
  }

  @Test
  void desktopRulesRequireActiveDesktopAndResolvePerDevice() {
    TenantContext.run(
        TENANT,
        () -> {
          try {
            var u = upload(false, "plugin");
            approvePublish(u);
            var d = delivery();
            var desktop = d.desktop();
            var id = UUID.randomUUID();
            var user =
                new AurigaPrincipal(
                    GENERAL.toString(),
                    TENANT,
                    PrincipalType.DEVICE,
                    TokenContext.DEVICE,
                    null,
                    id.toString(),
                    "member",
                    List.of(),
                    Set.of(ResourceAccess.READ),
                    clock.instant(),
                    null,
                    "desktop-test");
            var env =
                JSON.createObjectNode()
                    .put("clientId", id.toString())
                    .put("os", "windows")
                    .put("arch", "x64")
                    .put("dshVersion", "0.3.0-rc.3")
                    .put("nodeVersion", "24.22.3");
            var rule =
                JSON.createObjectNode()
                    .put("packageId", u.pkg.toString())
                    .put("scope", "member")
                    .put("targetId", GENERAL.toString())
                    .put("installationMode", "required")
                    .put("versionPolicy", "latest_compatible");
            var admin = actor(PUBLISHER);
            assertError(CommonErrors.FORBIDDEN, () -> desktop.plan(admin, env, key(), "\"0\""));
            assertError(CommonErrors.FORBIDDEN, () -> desktop.plan(user, env, key(), "\"0\""));
            desktops.add(id.toString());
            assertError(
                CommonErrors.FORBIDDEN,
                () ->
                    desktop.plan(
                        user,
                        env.deepCopy().put("clientId", UUID.randomUUID().toString()),
                        key(),
                        "\"0\""));
            var created = desktop.create(admin, rule, key(), "\"0\"");
            assertEquals(
                created, desktop.list(admin, 20, null, "member", "required").path("items").get(0));
            assertError(CommonErrors.CONFLICT, () -> desktop.create(admin, rule, key(), "\"0\""));
            var items = desktop.plan(user, env, key(), "\"0\"").path("items");
            JsonNode ready = null;
            for (var item : items)
              if (item.path("packageId").asString().equals(u.pkg.toString())) ready = item;
            assertNotNull(ready);
            assertEquals("ready", ready.path("status").asString());
            assertEquals(identity(u), ready.path("identity"));
            var request = JSON.createObjectNode();
            request.set("rule", rule);
            request.putArray("memberIds").add(GENERAL.toString());
            var preview = desktop.preview(admin, request, key(), "\"0\"");
            assertEquals("allowed", preview.path("items").path(0).path("status").asString());
            assertTrue(
                preview.path("items").path(0).path("devices").toString().contains(id.toString()));
            var choice =
                choose(id, u, "install").put("desktopPlanId", ready.path("planId").asString());
            assertError(
                CommonErrors.NOT_FOUND,
                () ->
                    d.select(
                        user,
                        choice.deepCopy().put("desktopPlanId", UUID.randomUUID().toString()),
                        key(),
                        "\"0\""));
            var selected = d.select(user, choice, key(), "\"0\"");
            assertEquals(1, selected.path("installationRevision").asLong());
            assertEquals("required", selected.path("resource").path("installationMode").asString());
            var batch =
                JSON.createObjectNode()
                    .put("clientId", id.toString())
                    .put("runId", UUID.randomUUID().toString());
            batch
                .putArray("items")
                .addObject()
                .put("packageId", u.pkg.toString())
                .put("status", "applied")
                .put("version", identity(u).path("version").asString());
            assertError(
                CommonErrors.FORBIDDEN, () -> desktop.results(admin, batch, key(), "\"0\""));
            assertTrue(desktop.results(user, batch, key(), "\"0\"").path("accepted").asBoolean());
            var other = upload(false, "plugin");
            approvePublish(other);
            var otherRule = rule.deepCopy().put("packageId", other.pkg.toString());
            var otherAssignment = desktop.create(admin, otherRule, key(), "\"0\"");
            var nextPage = batch.deepCopy();
            nextPage
                .putArray("items")
                .addObject()
                .put("packageId", other.pkg.toString())
                .put("status", "incompatible");
            assertTrue(
                desktop.results(user, nextPage, key(), "\"0\"").path("accepted").asBoolean());
            var otherPreview = request.deepCopy();
            otherPreview.set("rule", otherRule);
            var otherDevices =
                desktop
                    .preview(admin, otherPreview, key(), "\"0\"")
                    .path("items")
                    .get(0)
                    .path("devices");
            assertTrue(otherDevices.toString().contains(batch.path("runId").asString()));
            assertTrue(otherDevices.toString().contains("incompatible"));
            desktop.remove(admin, uuid(otherAssignment, "id"), key(), "\"1\"");
            d.report(user, memberReport(selected, "applied"), key(), "\"1\"");
            var repeat = desktop.plan(user, env, key(), "\"0\"").path("items");
            assertTrue(repeat.toString().contains(ready.path("planId").asString()));
            var manual = env.deepCopy();
            manual.putArray("packageIds").add(u.pkg.toString());
            var manualPlan = desktop.plan(user, manual, key(), "\"0\"").path("items").path(0);
            assertEquals("required", manualPlan.path("installationMode").asString());
            assertNotEquals(ready.path("planId"), manualPlan.path("planId"));
            var ticket =
                JSON.createObjectNode()
                    .put("clientId", id.toString())
                    .put("installationRevision", 1);
            ticket.set("identity", identity(u));
            d.ticket(user, ticket, key(), "\"1\"");
            desktop.remove(admin, uuid(created, "id"), key(), "\"1\"");
            assertError(CommonErrors.CONFLICT, () -> d.ticket(user, ticket, key(), "\"1\""));
            assertError(CommonErrors.CONFLICT, () -> d.select(user, choice, key(), "\"1\""));
            d.select(user, choose(id, u, "remove"), key(), "\"1\"");
            assertEquals(
                "optional",
                desktop
                    .plan(user, manual, key(), "\"0\"")
                    .path("items")
                    .path(0)
                    .path("installationMode")
                    .asString());
            var defaultRule =
                desktop.create(
                    admin, rule.deepCopy().put("installationMode", "default"), key(), "\"0\"");
            var defaultPlan = desktop.plan(user, manual, key(), "\"0\"").path("items").path(0);
            assertEquals("default", defaultPlan.path("installationMode").asString());
            assertEquals("ready", defaultPlan.path("status").asString());
            var explicit =
                d.select(
                    user,
                    choose(id, u, "install")
                        .put("desktopPlanId", defaultPlan.path("planId").asString()),
                    key(),
                    "\"2\"");
            assertEquals("optional", explicit.path("resource").path("installationMode").asString());
            assertEquals(
                "DISABLED",
                d.select(user, choose(id, u, "disable"), key(), "\"3\"")
                    .path("resource")
                    .path("desiredState")
                    .asString());
            assertEquals(
                "REMOVED",
                d.select(user, choose(id, u, "remove"), key(), "\"4\"")
                    .path("resource")
                    .path("desiredState")
                    .asString());
            desktop.remove(admin, uuid(defaultRule, "id"), key(), "\"1\"");
            // Legacy rules must not restore a desktop selection just because the user reconnects.
            var legacy = assign(d, u, "member", GENERAL, "required");
            var removed = d.installations(user, id, "plugin", 50, null).path("items").get(0);
            assertEquals("REMOVED", removed.path("resource").path("desiredState").asString());
            var rev = removed.path("installationRevision").asLong();
            d.report(user, memberReport(removed, "removed"), key(), "\"" + rev + "\"");
            d.select(user, choose(id, u, "install"), key(), "\"" + rev + "\"");
            var disabled = d.select(user, choose(id, u, "disable"), key(), "\"" + (rev + 1) + "\"");
            d.report(user, memberReport(disabled, "disabled"), key(), "\"" + (rev + 2) + "\"");
            for (int i = 0; i < 2; i++)
              assertEquals(
                  "DISABLED",
                  d.installations(user, id, "plugin", 50, null)
                      .path("items")
                      .get(0)
                      .path("resource")
                      .path("desiredState")
                      .asString());
            d.removeAssignment(admin, uuid(legacy, "id"), key(), etag(legacy));
            d.installations(user, id, "plugin", 50, null);
            var devices =
                desktop
                    .preview(admin, request, key(), "\"0\"")
                    .path("items")
                    .get(0)
                    .path("devices");
            boolean observed = false;
            for (var device : devices)
              if (id.toString().equals(device.path("clientId").asString())) {
                observed = true;
                assertEquals("disabled", device.path("state").asString());
                assertTrue(device.has("updatedAt"));
                assertEquals("applied", device.path("lastRun").path("status").asString());
                assertEquals(batch.path("runId"), device.path("lastRun").path("runId"));
                assertTrue(device.path("lastRun").has("reportedAt"));
              }
            assertTrue(observed);
            var acl = catalog.installAccess();
            var deny = JSON.createObjectNode().put("scope", "selected").put("requestable", true);
            deny.putArray("memberIds");
            deny.putArray("groupIds");
            acl.put(admin, u.pkg, deny, key(), etag(acl.policy(admin, u.pkg)));
            var approval = desktop.plan(user, manual, key(), "\"0\"").path("items").get(0);
            assertEquals("approval_required", approval.path("status").asString());
            assertEquals(u.version.toString(), approval.path("approvalVersionId").asString());
            assertFalse(approval.has("identity"));
            assertFalse(approval.has("planId"));
            assertEquals("requestable", approval.path("approvalState").asString());
            var application =
                acl.request(
                    user,
                    u.pkg,
                    JSON.createObjectNode()
                        .put("reason", "work")
                        .put("versionId", u.version.toString()),
                    key());
            var pending = desktop.plan(user, manual, key(), "\"0\"").path("items").get(0);
            assertEquals("pending", pending.path("approvalState").asString());
            assertFalse(pending.has("approvalReason"));
            acl.decide(
                admin,
                uuid(application, "id"),
                JSON.createObjectNode().put("decision", "reject").put("reason", "more details"),
                key(),
                etag(application));
            var rejected = desktop.plan(user, manual, key(), "\"0\"").path("items").get(0);
            assertEquals("rejected", rejected.path("approvalState").asString());
            assertEquals("more details", rejected.path("approvalReason").asString());
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  CatalogDelivery delivery() {
    var tenant = TENANT;
    var delivery = mock(ResourceMemberDelivery.class);
    when(delivery.revocations())
        .thenAnswer(
            call -> {
              var existing = db.revocations();
              if (existing != null
                  && Instant.parse(existing.path("expiresAt").asString())
                      .isAfter(clock.instant().plusSeconds(300))) return existing;
              var n =
                  JSON.createObjectNode()
                      .put("schemaVersion", 1)
                      .put("tenantId", tenant.toString())
                      .put(
                          "revision", existing == null ? 1 : existing.path("revision").asLong() + 1)
                      .put("issuedAt", clock.instant().toString())
                      .put("expiresAt", clock.instant().plusSeconds(86400).toString());
              n.set(
                  "revokedKids",
                  existing == null ? JSON.createArrayNode() : existing.path("revokedKids"));
              n.set(
                  "revokedArtifacts",
                  existing == null ? JSON.createArrayNode() : existing.path("revokedArtifacts"));
              return signing.sign(n, true);
            });
    return new CatalogDelivery(
        tx,
        db,
        access,
        catalog,
        delivery,
        new CatalogEvents(
            new OutboxEventPublisher(jdbc, "resource", "resource", null, JSON, clock, () -> {})),
        clock,
        new ResourceCursor(new byte[32], clock),
        () -> store);
  }

  ObjectNode identity(Upload u) {
    return JSON.createObjectNode()
        .put("tenantId", TENANT.toString())
        .put("packageId", u.pkg.toString())
        .put("versionId", u.version.toString())
        .put("kind", u.value.path("kind").asString())
        .put("version", u.value.path("version").asString())
        .put("manifestDigest", CatalogManifest.digest(u.manifest));
  }

  @ParameterizedTest
  @ValueSource(strings = {"skill", "plugin"})
  void memberTicketsReportsAndMaliciousWithdrawal(String kind) throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          try {
            var u = upload(false, kind);
            var review = decide(submit(u), GENERAL, "general");
            if (kind.equals("plugin")) review = decide(review, SECURITY, "security");
            publish(u, review);
            var d = delivery();
            UUID client = UUID.randomUUID();
            var selection = JSON.createObjectNode().put("clientId", client.toString());
            selection.set(
                "selection",
                JSON.createObjectNode().put("action", "install").set("identity", identity(u)));
            var installed = d.select(actor(GENERAL), selection, key(), "\"0\"");
            assertEquals("applying", installed.path("state").asString());
            assertEquals(
                identity(u),
                d.installations(actor(GENERAL), client, kind, 50, null)
                    .path("items")
                    .get(0)
                    .path("resource")
                    .path("identity"));
            assertTrue(catalogContains(actor(GENERAL), kind, u.pkg, 200, false, false));
            var ticketBody =
                JSON.createObjectNode()
                    .put("clientId", client.toString())
                    .put("installationRevision", 1);
            ticketBody.set("identity", identity(u));
            String ticketKey = key();
            var ticket = d.ticket(actor(GENERAL), ticketBody, ticketKey, "\"1\"");
            assertError(
                CommonErrors.CONFLICT,
                () -> d.ticket(actor(GENERAL), ticketBody, ticketKey, "\"1\""));
            assertFalse(
                tx.read(
                        () ->
                            db.rows(
                                "SELECT response FROM resource.resource_operation WHERE tenant_id=:tenant AND operation LIKE 'catalog/ticket/%'",
                                db.args()))
                    .toString()
                    .contains(ticket.path("ticket").asString()));
            var download =
                JSON.createObjectNode()
                    .put("clientId", client.toString())
                    .put("ticket", ticket.path("ticket").asString())
                    .put("artifactId", "payload");
            assertArrayEquals(
                u.payload,
                d.download(actor(GENERAL), download, key(), "\"1\"", false).readAllBytes());
            assertError(
                CommonErrors.CONFLICT,
                () -> d.download(actor(GENERAL), download, key(), "\"1\"", false));
            assertError(
                CommonErrors.NOT_FOUND,
                () -> d.download(actor(PUBLISHER), download, key(), "\"1\"", false));
            var report =
                ticketBody
                    .deepCopy()
                    .put("selectionRevision", 1)
                    .put("generation", 1)
                    .put("observedGeneration", 2)
                    .put("reportSource", "member")
                    .put("observedAt", clock.instant().toString())
                    .put("state", "applied");
            assertError(
                CatalogStatePolicy.conflict().errorCode(),
                () -> d.report(actor(GENERAL), report, key(), "\"1\""));
            report.put("observedGeneration", 1);
            assertEquals(
                "applied",
                d.report(actor(GENERAL), report, key(), "\"1\"").path("state").asString());
            var renew = ticketBody.deepCopy().put("selectionRevision", 1).put("releaseSequence", 1);
            String renewKey = key();
            var renewed = d.renew(actor(GENERAL), renew, renewKey, "\"1\"");
            assertError(
                CommonErrors.CONFLICT, () -> d.renew(actor(GENERAL), renew, renewKey, "\"1\""));
            assertFalse(
                tx.read(
                        () ->
                            db.rows(
                                "SELECT response FROM resource.resource_operation WHERE tenant_id=:tenant AND operation LIKE 'catalog/renew/%'",
                                db.args()))
                    .toString()
                    .contains(renewed.path("ticket").asString()));
            assertEquals(identity(u), renewed.path("resource").path("identity"));
            assertTrue(renewed.has("ticket"));
            var current = catalog.detail(actor(AUTHOR), u.pkg, u.version, false);
            catalog.withdraw(
                actor(PUBLISHER),
                u.pkg,
                u.version,
                reason().put("mode", "malicious"),
                key(),
                etag(current));
            assertError(
                CommonErrors.NOT_FOUND,
                () -> d.download(actor(GENERAL), download, key(), "\"1\"", false));
            assertError(
                CommonErrors.NOT_FOUND,
                () -> catalog.download(actor(AUTHOR), u.pkg, u.version, "payload", false));
            return null;
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @Test
  void riskRaiseInvalidatesPreviousRevisionAndBadUploadClosesStreams() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          try {
            var u = upload(false);
            var review = decide(submit(u), GENERAL, "general");
            var original = review.path("version");
            var raise =
                JSON.createObjectNode()
                    .put("decision", "approve")
                    .put("role", "security")
                    .put("reason", "command review required")
                    .put("digest", original.path("digest").asString())
                    .put("versionRevision", original.path("revision").asLong())
                    .put("riskLevel", "r2");
            var raised =
                catalog.decide(
                    actor(SECURITY),
                    UUID.fromString(review.path("reviewId").asString()),
                    raise,
                    key(),
                    etag(review));
            assertEquals("pending", raised.path("status").asString());
            assertEquals("r2", raised.path("version").path("risk").path("level").asString());
            assertError(
                CommonErrors.PRECONDITION_FAILED,
                () ->
                    catalog.decide(
                        actor(SECURITY),
                        UUID.fromString(raised.path("reviewId").asString()),
                        raise,
                        key(),
                        etag(raised)));
            var lower =
                raise
                    .deepCopy()
                    .put("versionRevision", raised.path("version").path("revision").asLong())
                    .put("riskLevel", "r1");
            assertError(
                CommonErrors.VALIDATION_FAILED,
                () ->
                    catalog.decide(
                        actor(SECURITY),
                        UUID.fromString(raised.path("reviewId").asString()),
                        lower,
                        key(),
                        etag(raised)));
            var first = decide(raised, SECURITY, "security");
            assertEquals("pending", first.path("status").asString());
            assertEquals("approved", decide(first, GENERAL, "general").path("status").asString());
            var closed = new AtomicBoolean();
            var stream =
                new ByteArrayInputStream(u.payload) {
                  @Override
                  public void close() throws IOException {
                    closed.set(true);
                    super.close();
                  }
                };
            assertError(
                CommonErrors.VALIDATION_FAILED,
                () ->
                    catalog.upload(
                        actor(AUTHOR),
                        u.pkg,
                        uploadMetadata(u.manifest, "9.0.0"),
                        u.manifest,
                        List.of(stream),
                        key(),
                        "\"2\""));
            assertTrue(closed.get());
            return null;
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @Test
  void maliciousArtifactReuseWithdrawsEveryReferencingVersionAndPreservesHighWater()
      throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          try {
            var first = upload(false);
            publish(first, decide(submit(first), GENERAL, "general"));
            var m = (ObjectNode) JSON.readTree(first.manifest);
            m.put("version", "1.0.1");
            byte[] raw = JSON.writeValueAsBytes(m);
            var pack = catalog.detail(actor(AUTHOR), first.pkg, null, false);
            var next =
                catalog.upload(
                    actor(AUTHOR),
                    first.pkg,
                    uploadMetadata(raw, "1.0.1"),
                    raw,
                    List.of(new ByteArrayInputStream(first.payload)),
                    key(),
                    etag(pack));
            var second =
                new Upload(
                    first.pkg,
                    UUID.fromString(next.path("id").asString()),
                    next,
                    raw,
                    first.payload);
            publish(second, decide(submit(second), GENERAL, "general"));
            var old = catalog.detail(actor(AUTHOR), first.pkg, first.version, false);
            catalog.withdraw(
                actor(PUBLISHER),
                first.pkg,
                first.version,
                reason().put("mode", "malicious"),
                key(),
                etag(old));
            assertEquals(
                "withdrawn",
                catalog
                    .detail(actor(AUTHOR), second.pkg, second.version, false)
                    .path("state")
                    .asString());
            assertEquals(
                2L,
                tx.read(
                    () ->
                        db.row(
                                "SELECT release_high_water FROM resource.catalog_package WHERE tenant_id=:tenant AND id=:id",
                                db.args("id", first.pkg))
                            .get("release_high_water")));
            assertTrue(
                tx.read(
                        () ->
                            db.rows(
                                    "SELECT * FROM resource.resource_revoked_artifact WHERE tenant_id=:tenant AND package_id=:id",
                                    db.args("id", first.pkg))
                                .size())
                    >= 4);
            return null;
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  ObjectNode selection(Upload u, String action) {
    var n = JSON.createObjectNode().put("action", action);
    n.set("identity", identity(u));
    return n;
  }

  ObjectNode memberSelection(Upload u, UUID client, String action) {
    var n = JSON.createObjectNode().put("clientId", client.toString());
    n.set("selection", selection(u, action));
    return n;
  }

  ObjectNode memberReport(JsonNode installed, String state) {
    var n =
        JSON.createObjectNode()
            .put("clientId", installed.path("clientId").asString())
            .put("installationRevision", installed.path("installationRevision").asLong())
            .put("selectionRevision", installed.path("selectionRevision").asLong())
            .put("generation", installed.path("generation").asLong())
            .put("observedGeneration", installed.path("generation").asLong())
            .put("reportSource", "member")
            .put("observedAt", clock.instant().toString())
            .put("state", state);
    n.set("identity", installed.path("resource").path("identity"));
    return n;
  }

  @ParameterizedTest
  @ValueSource(strings = {"install", "disable", "remove"})
  void memberPluginObservationsIgnoreIntentButPreserveCasAndRecover(String action)
      throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          try {
            var u = upload(false, "plugin");
            approvePublish(u);
            var d = delivery();
            UUID client = UUID.randomUUID();
            var initial =
                d.select(actor(GENERAL), memberSelection(u, client, "install"), key(), "\"0\"");
            var installed =
                action.equals("install")
                    ? initial
                    : d.select(actor(GENERAL), memberSelection(u, client, action), key(), "\"1\"");
            String tag = "\"" + installed.path("installationRevision").asLong() + "\"";
            long generation = installed.path("generation").asLong();
            String desired = installed.path("resource").path("desiredState").asString();
            for (String state : List.of("applied", "disabled", "removed", "applied")) {
              var reported = d.report(actor(GENERAL), memberReport(installed, state), key(), tag);
              assertEquals(state, reported.path("state").asString());
              assertEquals(generation, reported.path("generation").asLong());
              assertEquals(desired, reported.path("resource").path("desiredState").asString());
              var row =
                  tx.read(
                      () ->
                          db.row(
                              "SELECT collected_generation,market_installed FROM resource.catalog_installation WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:client AND package_id=:pkg",
                              db.args("owner", GENERAL, "client", client, "pkg", u.pkg)));
              assertNull(row.get("collected_generation"));
              assertEquals(!state.equals("removed"), row.get("market_installed"));
            }
            for (String field :
                List.of(
                    "generation",
                    "observedGeneration",
                    "selectionRevision",
                    "installationRevision")) {
              var stale = memberReport(installed, "removed");
              stale.put(field, stale.path(field).asLong() + 1);
              assertError(
                  CatalogStatePolicy.conflict().errorCode(),
                  () -> d.report(actor(GENERAL), stale, key(), tag));
            }
            assertError(
                CommonErrors.PRECONDITION_FAILED,
                () -> d.report(actor(GENERAL), memberReport(installed, "removed"), key(), "\"0\""));
            assertThrows(
                AurigaException.class,
                () -> d.report(actor(AUTHOR), memberReport(installed, "removed"), key(), tag));
            assertThrows(
                AurigaException.class,
                () ->
                    TenantContext.call(
                        UUID.randomUUID(),
                        () ->
                            d.report(
                                actor(GENERAL), memberReport(installed, "removed"), key(), tag)));
            for (String field : List.of("state", "reportSource", "clientId")) {
              var invalid = memberReport(installed, "removed");
              invalid.put(
                  field,
                  field.equals("clientId")
                      ? UUID.randomUUID().toString()
                      : field.equals("state") ? "unknown" : "node");
              assertThrows(
                  AurigaException.class, () -> d.report(actor(GENERAL), invalid, key(), tag));
            }
            var forged = memberReport(installed, "removed").deepCopy();
            ((ObjectNode) forged.path("identity")).put("versionId", UUID.randomUUID().toString());
            assertThrows(AurigaException.class, () -> d.report(actor(GENERAL), forged, key(), tag));
            // Simulate a pre-boundary tombstone: keep its current generation/CAS, clear only
            // the collection marker once a valid native fact arrives.
            tx.write(
                () ->
                    db.update(
                        "UPDATE resource.catalog_installation SET collected_generation=:generation WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:client AND package_id=:pkg",
                        db.args(
                            "generation",
                            generation,
                            "owner",
                            GENERAL,
                            "client",
                            client,
                            "pkg",
                            u.pkg)));
            assertEquals(
                "applied",
                d.report(actor(GENERAL), memberReport(installed, "applied"), key(), tag)
                    .path("state")
                    .asString());
            assertNull(
                tx.read(
                        () ->
                            db.row(
                                "SELECT collected_generation FROM resource.catalog_installation WHERE tenant_id=:tenant AND owner_id=:owner AND client_id=:client AND package_id=:pkg",
                                db.args("owner", GENERAL, "client", client, "pkg", u.pkg)))
                    .get("collected_generation"));
            return null;
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @Test
  void memberRemovalAcknowledgementAndReinstallKeepPersistentCas() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          try {
            var u = upload(false);
            publish(u, decide(submit(u), GENERAL, "general"));
            var d = delivery();
            UUID client = UUID.randomUUID();
            var installed =
                d.select(actor(GENERAL), memberSelection(u, client, "install"), key(), "\"0\"");
            assertEquals(1, installed.path("resource").path("installationRevision").asLong());
            String removeKey = key();
            var remove = memberSelection(u, client, "remove");
            var tombstone = d.select(actor(GENERAL), remove, removeKey, "\"1\"");
            assertEquals("applying", tombstone.path("state").asString());
            assertEquals("REMOVED", tombstone.path("resource").path("desiredState").asString());
            assertEquals(2, tombstone.path("resource").path("installationRevision").asLong());
            assertFalse(tombstone.path("resource").path("enabled").asBoolean());
            assertEquals(
                ResourceSigning.canonical(tombstone),
                ResourceSigning.canonical(d.select(actor(GENERAL), remove, removeKey, "\"1\"")));
            assertError(
                CatalogStatePolicy.conflict().errorCode(),
                () -> d.report(actor(GENERAL), memberReport(tombstone, "applied"), key(), "\"2\""));
            assertError(
                CatalogStatePolicy.conflict().errorCode(),
                () ->
                    d.report(actor(GENERAL), memberReport(tombstone, "disabled"), key(), "\"2\""));
            var removed =
                d.report(actor(GENERAL), memberReport(tombstone, "removed"), key(), "\"2\"");
            assertEquals("removed", removed.path("state").asString());
            var history =
                d.installations(actor(GENERAL), client, null, 50, null).path("items").get(0);
            assertEquals(2, history.path("installationRevision").asLong());
            assertEquals(
                tombstone.path("generation").asLong() + 1, history.path("generation").asLong());
            assertError(
                CatalogStatePolicy.conflict().errorCode(),
                () -> d.report(actor(GENERAL), memberReport(history, "removed"), key(), "\"2\""));
            var reinstalled =
                d.select(actor(GENERAL), memberSelection(u, client, "install"), key(), "\"2\"");
            assertEquals(3, reinstalled.path("resource").path("installationRevision").asLong());
            assertEquals("ENABLED", reinstalled.path("resource").path("desiredState").asString());
            assertError(
                CatalogStatePolicy.conflict().errorCode(),
                () -> d.report(actor(GENERAL), memberReport(tombstone, "removed"), key(), "\"3\""));
            var renew =
                JSON.createObjectNode()
                    .put("clientId", client.toString())
                    .put("installationRevision", 3)
                    .put("selectionRevision", reinstalled.path("selectionRevision").asLong())
                    .put("releaseSequence", 1);
            renew.set("identity", identity(u));
            var renewed = d.renew(actor(GENERAL), renew, key(), "\"3\"");
            assertEquals(3, renewed.path("resource").path("installationRevision").asLong());
            assertEquals(
                "applied",
                d.report(actor(GENERAL), memberReport(reinstalled, "applied"), key(), "\"3\"")
                    .path("state")
                    .asString());
            return null;
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  ObjectNode trustInput(Upload upload, JsonNode envelope) {
    var input =
        JSON.createObjectNode()
            .put("protocol", 2)
            .put("now", clock.instant().toString())
            .put("rawManifest", new String(upload.manifest, StandardCharsets.UTF_8));
    input.set("expected", identity(upload));
    input.set("envelope", envelope);
    input.set(
        "artifactBytes",
        JSON.createObjectNode().put("payload", Base64.getEncoder().encodeToString(upload.payload)));
    return input;
  }

  CatalogTrust verifier() {
    var trust = JSON.createObjectNode();
    trust.set(
        "release",
        JSON.createObjectNode()
            .put("kid", "release")
            .put(
                "publicKeySpkiBase64",
                Base64.getEncoder().encodeToString(releaseKey.getPublic().getEncoded())));
    trust.set(
        "revocation",
        JSON.createObjectNode()
            .put("kid", "revoke")
            .put(
                "publicKeySpkiBase64",
                Base64.getEncoder().encodeToString(revocationKey.getPublic().getEncoded())));
    return new CatalogTrust(trust);
  }

  @Test
  void actualReleaseAndRevocationsPassIndependentVerification() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          try {
            var u = upload(false);
            var published = publish(u, decide(submit(u), GENERAL, "general"));
            var input = trustInput(u, published.path("resourceEnvelope"));
            var verifier = verifier();
            assertDoesNotThrow(() -> verifier.verify("release", input));
            var tampered = input.deepCopy();
            ((ObjectNode) tampered.path("envelope")).put("releaseSequence", 2);
            assertEquals(
                "signature",
                assertThrows(
                        IllegalArgumentException.class, () -> verifier.verify("release", tampered))
                    .getMessage());
            var current = catalog.detail(actor(AUTHOR), u.pkg, u.version, false);
            catalog.withdraw(
                actor(PUBLISHER),
                u.pkg,
                u.version,
                reason().put("mode", "malicious"),
                key(),
                etag(current));
            var revoked = JSON.createObjectNode();
            revoked.set("release", input);
            revoked.set("list", tx.read(() -> db.revocations()));
            assertEquals(
                "revoked",
                assertThrows(
                        IllegalArgumentException.class,
                        () -> verifier.verify("revocation", revoked))
                    .getMessage());
            return null;
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
  }

  @Test
  void concurrentDownloadsConsumeExactlyOneTicket() throws Exception {
    var d = delivery();
    UUID client = UUID.randomUUID();
    var download =
        TenantContext.call(
            TENANT,
            () -> {
              try {
                var u = upload(false);
                publish(u, decide(submit(u), GENERAL, "general"));
                d.select(actor(GENERAL), memberSelection(u, client, "install"), key(), "\"0\"");
                var input =
                    JSON.createObjectNode()
                        .put("clientId", client.toString())
                        .put("installationRevision", 1);
                input.set("identity", identity(u));
                var ticket = d.ticket(actor(GENERAL), input, key(), "\"1\"");
                return JSON.createObjectNode()
                    .put("clientId", client.toString())
                    .put("ticket", ticket.path("ticket").asString())
                    .put("artifactId", "payload");
              } catch (Exception e) {
                throw new RuntimeException(e);
              }
            });
    try (var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
      var start = new java.util.concurrent.CountDownLatch(1);
      var attempts = new ArrayList<java.util.concurrent.Future<Boolean>>();
      for (int i = 0; i < 2; i++)
        attempts.add(
            executor.submit(
                () -> {
                  start.await();
                  return TenantContext.call(
                      TENANT,
                      () -> {
                        try (var stream =
                            d.download(actor(GENERAL), download, key(), "\"1\"", false)) {
                          stream.readAllBytes();
                          return true;
                        } catch (AurigaException e) {
                          assertEquals(CommonErrors.CONFLICT, e.errorCode());
                          return false;
                        } catch (IOException e) {
                          throw new UncheckedIOException(e);
                        }
                      });
                }));
      start.countDown();
      int success = 0;
      for (var attempt : attempts)
        if (attempt.get(20, java.util.concurrent.TimeUnit.SECONDS)) success++;
      assertEquals(1, success);
    }
  }

  @Test
  void lifecycleDeleteDraftCancelSubmissionAndDeleteUnpublishedPackage() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false, "skill");
          String originalName =
              catalog.detail(actor(AUTHOR), u.pkg, null, false).path("name").asString();
          String originalVersion = u.value.path("version").asString();

          // Submit then verify pending_review version cannot be deleted directly.
          var review = submit(u);
          var pending = catalog.detail(actor(AUTHOR), u.pkg, u.version, false);
          assertEquals("pending_review", pending.path("state").asString());
          assertError(
              CommonErrors.CONFLICT,
              () -> catalog.deleteVersion(actor(AUTHOR), u.pkg, u.version, key(), etag(pending)));

          // Author cancels submission -> back to draft, review marked cancelled.
          var cancelled =
              catalog.cancelSubmission(
                  actor(AUTHOR),
                  u.pkg,
                  u.version,
                  JSON.createObjectNode().put("reason", "fix typo"),
                  key(),
                  etag(pending));
          assertEquals("draft", cancelled.path("state").asString());
          assertEquals(
              "cancelled",
              catalog
                  .reviewDetail(actor(GENERAL), UUID.fromString(review.path("reviewId").asString()))
                  .path("status")
                  .asString());

          // Delete draft version -> releases version string for re-upload.
          catalog.deleteVersion(actor(AUTHOR), u.pkg, u.version, key(), etag(cancelled));
          assertError(
              CommonErrors.NOT_FOUND, () -> catalog.detail(actor(AUTHOR), u.pkg, u.version, false));

          // Delete unpublished package -> releases package name for reuse.
          var packDetail = catalog.detail(actor(AUTHOR), u.pkg, null, false);
          catalog.deletePackage(actor(AUTHOR), u.pkg, key(), etag(packDetail));
          assertError(
              CommonErrors.NOT_FOUND, () -> catalog.detail(actor(AUTHOR), u.pkg, null, false));

          var recreated =
              catalog.create(
                  actor(AUTHOR),
                  JSON.createObjectNode()
                      .put("kind", "skill")
                      .put("name", originalName)
                      .put("visibility", "tenant"),
                  key(),
                  "\"0\"");
          assertEquals(originalName, recreated.path("name").asString());
          assertEquals("1.0.0", originalVersion);
          return null;
        });
  }

  @Test
  void republishWithdrawnAndDeprecatedVersionsEnforcesSafetyRules() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var u = upload(false, "skill");
          var rev = submit(u);
          decide(rev, GENERAL, "general");
          var approved = catalog.detail(actor(PUBLISHER), u.pkg, u.version, true);
          var firstPub =
              catalog.publish(
                  actor(PUBLISHER),
                  u.pkg,
                  u.version,
                  JSON.createObjectNode().put("reason", "initial release"),
                  key(),
                  etag(approved));
          long firstSeq = firstPub.path("releaseSequence").asLong();
          assertEquals("published", firstPub.path("state").asString());

          // Ordinary withdraw -> republish succeeds with strictly higher release sequence.
          var withdrawn =
              catalog.withdraw(
                  actor(PUBLISHER),
                  u.pkg,
                  u.version,
                  JSON.createObjectNode().put("mode", "withdrawn").put("reason", "pause"),
                  key(),
                  etag(firstPub));
          assertEquals("withdrawn", withdrawn.path("state").asString());

          // Author cannot republish own withdrawn version.
          assertError(
              CommonErrors.FORBIDDEN,
              () ->
                  catalog.publish(
                      actor(AUTHOR),
                      u.pkg,
                      u.version,
                      JSON.createObjectNode().put("reason", "self republish"),
                      key(),
                      etag(withdrawn)));

          var republished =
              catalog.publish(
                  actor(PUBLISHER),
                  u.pkg,
                  u.version,
                  JSON.createObjectNode().put("reason", "restore after fix"),
                  key(),
                  etag(withdrawn));
          assertEquals("published", republished.path("state").asString());
          assertTrue(republished.path("releaseSequence").asLong() > firstSeq);

          // Deprecate -> republish succeeds again.
          var deprecated =
              catalog.deprecate(
                  actor(PUBLISHER),
                  u.pkg,
                  u.version,
                  JSON.createObjectNode().put("reason", "soft deprecate"),
                  key(),
                  etag(republished));
          assertEquals("deprecated", deprecated.path("state").asString());
          var restoredFromDep =
              catalog.publish(
                  actor(PUBLISHER),
                  u.pkg,
                  u.version,
                  JSON.createObjectNode().put("reason", "restore deprecated"),
                  key(),
                  etag(deprecated));
          assertEquals("published", restoredFromDep.path("state").asString());
          assertTrue(
              restoredFromDep.path("releaseSequence").asLong()
                  > republished.path("releaseSequence").asLong());

          // Malicious revocation permanently blocks republish.
          var revoked =
              catalog.withdraw(
                  actor(PUBLISHER),
                  u.pkg,
                  u.version,
                  JSON.createObjectNode().put("mode", "malicious").put("reason", "compromised"),
                  key(),
                  etag(restoredFromDep));
          assertError(
              CommonErrors.FORBIDDEN,
              () ->
                  catalog.publish(
                      actor(PUBLISHER),
                      u.pkg,
                      u.version,
                      JSON.createObjectNode().put("reason", "cannot restore malicious"),
                      key(),
                      etag(revoked)));
          return null;
        });
  }

  @Test
  void lifecyclePatchMetadataDeprecateAndWithdrawWithFallback() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var v1 = upload(false, "skill");
          approvePublish(v1);

          // Upload and publish v1.1.0 on the same package.
          var m2 = (ObjectNode) v1.value.path("manifest").deepCopy();
          m2.put("version", "1.1.0");
          byte[] raw2 = m2.toString().getBytes(StandardCharsets.UTF_8);
          var packBeforeV2 = catalog.detail(actor(AUTHOR), v1.pkg, null, false);
          var v2Node =
              catalog.upload(
                  actor(AUTHOR),
                  v1.pkg,
                  uploadMetadata(raw2, "1.1.0"),
                  raw2,
                  List.of(new ByteArrayInputStream(v1.payload)),
                  key(),
                  etag(packBeforeV2));
          var v2 =
              new Upload(
                  v1.pkg, UUID.fromString(v2Node.path("id").asString()), v2Node, raw2, v1.payload);
          approvePublish(v2);

          // PATCH visibility & enabled & defaultVersionId.
          var pNow = catalog.detail(actor(PUBLISHER), v1.pkg, null, false);
          assertEquals(v2.version.toString(), pNow.path("defaultVersionId").asString());
          var patched =
              catalog.updatePackage(
                  actor(PUBLISHER),
                  v1.pkg,
                  JSON.createObjectNode()
                      .put("visibility", "members")
                      .put("defaultVersionId", v1.version.toString())
                      .put("enabled", false),
                  key(),
                  etag(pNow));
          assertEquals("members", patched.path("visibility").asString());
          assertEquals(v1.version.toString(), patched.path("defaultVersionId").asString());
          assertFalse(patched.path("enabled").asBoolean());

          // Re-enable and switch back to v2 as default.
          patched =
              catalog.updatePackage(
                  actor(PUBLISHER),
                  v1.pkg,
                  JSON.createObjectNode()
                      .put("defaultVersionId", v2.version.toString())
                      .put("enabled", true),
                  key(),
                  etag(patched));
          assertTrue(patched.path("enabled").asBoolean());

          // Withdraw v2 with fallbackVersionId = v1 -> package stays enabled on v1.
          var v2Fresh = catalog.detail(actor(PUBLISHER), v1.pkg, v2.version, false);
          var withdrawn =
              catalog.withdraw(
                  actor(PUBLISHER),
                  v1.pkg,
                  v2.version,
                  JSON.createObjectNode()
                      .put("mode", "withdrawn")
                      .put("reason", "rollback to v1")
                      .put("fallbackVersionId", v1.version.toString()),
                  key(),
                  etag(v2Fresh));
          assertEquals("withdrawn", withdrawn.path("state").asString());
          var afterWithdraw = catalog.detail(actor(PUBLISHER), v1.pkg, null, false);
          assertTrue(afterWithdraw.path("enabled").asBoolean());
          assertEquals(v1.version.toString(), afterWithdraw.path("defaultVersionId").asString());

          // Deprecate v1.
          var v1Fresh = catalog.detail(actor(PUBLISHER), v1.pkg, v1.version, false);
          var deprecated =
              catalog.deprecate(
                  actor(PUBLISHER),
                  v1.pkg,
                  v1.version,
                  JSON.createObjectNode().put("reason", "superseded"),
                  key(),
                  etag(v1Fresh));
          assertEquals("deprecated", deprecated.path("state").asString());
          return null;
        });
  }

  @Test
  void lifecycleImpactAndArchivePackageWithCascade() throws Exception {
    TenantContext.call(
        TENANT,
        () -> {
          var d = delivery();
          var u = upload(false, "skill");
          approvePublish(u);
          assign(d, u, "tenant", TENANT, "required");

          var impact = catalog.impact(actor(PUBLISHER), u.pkg, null);
          assertEquals(1, impact.path("publishedVersionCount").asLong());
          assertEquals(1, impact.path("assignmentCount").asLong());
          assertEquals(1, impact.path("requiredAssignmentCount").asLong());

          // Published package cannot be physically deleted.
          var pack = catalog.detail(actor(PUBLISHER), u.pkg, null, false);
          assertError(
              CommonErrors.CONFLICT,
              () -> catalog.deletePackage(actor(PUBLISHER), u.pkg, key(), etag(pack)));

          // Archive without cascade fails when published versions/assignments remain.
          assertError(
              CommonErrors.CONFLICT,
              () ->
                  catalog.archivePackage(
                      actor(PUBLISHER),
                      u.pkg,
                      JSON.createObjectNode().put("reason", "retire").put("cascade", false),
                      key(),
                      etag(pack)));

          // Archive with cascade withdraws versions, disables assignments, hides from default list.
          var archived =
              catalog.archivePackage(
                  actor(PUBLISHER),
                  u.pkg,
                  JSON.createObjectNode().put("reason", "retire").put("cascade", true),
                  key(),
                  etag(pack));
          assertTrue(archived.path("archived").asBoolean());
          assertFalse(archived.path("archivedAt").isNull());
          assertFalse(archived.path("enabled").asBoolean());
          assertTrue(archived.path("defaultVersionId").isNull());

          assertFalse(catalogContains(actor(PUBLISHER), "skill", u.pkg, 50, false, false));
          assertTrue(catalogContains(actor(PUBLISHER), "skill", u.pkg, 50, false, true));

          // Archived package cannot be patched.
          assertError(
              CommonErrors.CONFLICT,
              () ->
                  catalog.updatePackage(
                      actor(PUBLISHER),
                      u.pkg,
                      JSON.createObjectNode().put("visibility", "members"),
                      key(),
                      etag(archived)));
          return null;
        });
  }
}
