package auriga.workspace;

import static auriga.contracts.iam.v1.SessionAudience.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import auriga.common.audit.OutboxAuditLogger;
import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.events.*;
import auriga.common.grpc.*;
import auriga.common.persistence.*;
import auriga.contracts.iam.v1.SessionAudience;
import auriga.contracts.org.v1.*;
import auriga.contracts.workspace.v1.*;
import auriga.testsupport.PostgresExtension;
import auriga.workspace.api.WorkspaceInputs;
import auriga.workspace.app.CloudDshService;
import auriga.workspace.persistence.WorkspaceStore;
import io.grpc.Status;
import java.time.Clock;
import java.util.*;
import java.util.concurrent.*;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.json.JsonMapper;

@ExtendWith(PostgresExtension.class)
class CloudDshPostgresTest {
  private static WorkspaceStore store;
  private static OutboxAuditLogger audit;
  private final UUID tenant = UUID.randomUUID();
  private final CloudActor admin = actor(tenant, SESSION_AUDIENCE_ADMIN);
  private final CloudActor alice = actor(tenant, SESSION_AUDIENCE_PORTAL);
  private final CloudActor bob = actor(tenant, SESSION_AUDIENCE_PORTAL);
  private final CloudTarget target = target();
  private final WorkspaceInputs org = mock(WorkspaceInputs.class);
  private CloudDshService grants;

  @BeforeAll
  static void migrate() {
    var roles =
        PostgresExtension.serviceRoles(
            CloudDshPostgresTest.class, "workspace_owner", "workspace_app", "workspace");
    CommonMigrations.migrate(roles.owner().dataSource(), "workspace");
    var service =
        CommonMigrations.serviceFlyway(
            Flyway.configure()
                .dataSource(roles.owner().dataSource())
                .schemas("workspace")
                .defaultSchema("workspace")
                .locations("classpath:db/workspace")
                .load());
    service.migrate();
    assertEquals(0, service.migrate().migrationsExecuted);
    var owner = new JdbcTemplate(roles.owner().dataSource());
    assertEquals(
        List.of(
            "auriga_common_schema_history",
            "cloud_dsh_grant",
            "cloud_dsh_name",
            "dead_letter_event",
            "flyway_schema_history",
            "outbox_event",
            "processed_event"),
        owner.queryForList(
            "SELECT tablename FROM pg_tables WHERE schemaname='workspace' ORDER BY tablename",
            String.class));
    assertEquals(
        List.of("28 BASELINE", "29 SQL", "30 SQL"),
        owner.queryForList(
            "SELECT version || ' ' || type FROM workspace.flyway_schema_history ORDER BY installed_rank",
            String.class));
    var ds = roles.runtime().dataSource();
    store = new WorkspaceStore(new JdbcTemplate(ds), new TenantTransactionManager(ds));
    audit =
        new OutboxAuditLogger(
            new OutboxEventPublisher(
                store.jdbc,
                "workspace",
                "workspace",
                new EventSchemas(),
                JsonMapper.builder().build(),
                Clock.systemUTC(),
                null));
  }

  @BeforeEach
  void setup() {
    grants = new CloudDshService(store, org, audit);
    for (var actor : List.of(alice, bob)) {
      when(org.member(tenant, UUID.fromString(actor.getAccountId())))
          .thenReturn(
              Member.newBuilder()
                  .setAccountId(actor.getAccountId())
                  .setTenantId(tenant.toString())
                  .setMemberType(MemberType.MEMBER_TYPE_MEMBER)
                  .setStatus(MemberStatus.MEMBER_STATUS_ACTIVE)
                  .build());
    }
  }

  @Test
  void renameIsScopedToInstallationAndDoesNotGrantAccessOrInvalidateSessions() {
    TenantContext.run(
        tenant,
        () -> {
          var changeName =
              RenameAgentRequest.newBuilder().setActor(admin).setTarget(target).setName("通用助手");
          assertThrows(
              AurigaException.class,
              () -> grants.rename(changeName.clone().setActor(alice).build()));
          for (var invalid : List.of(" ", "a\nb", "x".repeat(65), "a\u202eb"))
            assertThrows(
                AurigaException.class,
                () -> grants.rename(changeName.clone().setName(invalid).build()));
          grants.rename(changeName.build());
          assertEquals(0, grants.list(admin).getFirst().getRevision());
          assertTrue(grants.list(alice).isEmpty());
          assertThrows(AurigaException.class, () -> grants.rename(changeName.build()));
          grants.set(change(target, 0, alice));
          assertEquals("通用助手", grants.list(alice).getFirst().getDisplayName());
          grants.rename(changeName.setExpectedNameRevision(1).setName("网络助手").build());
          assertThrows(AurigaException.class, () -> grants.rename(changeName.build()));
          assertEquals(2, grants.check(admin, target).getNameRevision());
          var visible = grants.check(alice, target);
          assertEquals("网络助手", visible.getDisplayName());
          assertEquals(1, visible.getRevision());
          assertEquals(0, visible.getNameRevision());
          assertTrue(grants.list(bob).isEmpty());
          assertTrue(
              grants
                  .check(admin, target.toBuilder().setDeploymentId("f".repeat(64)).build())
                  .getDisplayName()
                  .isEmpty());
        });
  }

  @Test
  void personalAccessDoesNotSurviveRevocationReassignmentOrReinstallation() {
    TenantContext.run(
        tenant,
        () -> {
          assertEquals(0, grants.check(admin, target).getRevision());
          assertTrue(grants.list(admin).isEmpty());
          hidden(() -> grants.check(alice, target));
          var first = grants.set(change(target, 0, alice));
          assertEquals(1, first.getRevision());
          assertEquals(first, grants.check(alice, target));
          hidden(() -> grants.check(bob, target));
          assertTrue(grants.list(bob).isEmpty());
          var second = grants.set(change(target(), 0, alice));
          assertEquals(Set.of(first, second), Set.copyOf(grants.list(alice)));
          var replacement = target.toBuilder().setDeploymentId("b".repeat(64)).build();
          assertEquals(0, grants.check(admin, replacement).getRevision());
          hidden(() -> grants.check(alice, replacement));
          var task =
              TaskIdentityRequest.newBuilder()
                  .setActor(alice)
                  .setTarget(target)
                  .setRevision(1)
                  .build();
          assertTrue(grants.withGrant(task, () -> true));
          hidden(() -> grants.withGrant(task.toBuilder().setActor(bob).build(), () -> fail()));
          hidden(
              () ->
                  grants.withGrant(task.toBuilder().setTarget(replacement).build(), () -> fail()));
          var revoked = grants.set(change(target, 1, null));
          assertEquals(2, revoked.getRevision());
          assertTrue(revoked.getMemberId().isEmpty());
          assertEquals(revoked, grants.check(admin, target));
          assertEquals(Set.of(second, revoked), Set.copyOf(grants.list(admin)));
          assertEquals(List.of(second), grants.list(alice));
          hidden(() -> grants.check(alice, target));
          hidden(() -> grants.withGrant(task, () -> fail()));
          var stale = assertThrows(AurigaException.class, () -> grants.set(change(target, 0, bob)));
          var status = GrpcErrors.toStatus(stale);
          assertEquals(Status.Code.FAILED_PRECONDITION, status.getStatus().getCode());
          assertEquals(
              "common.precondition_failed", status.getTrailers().get(GrpcMetadata.ERROR_CODE));
          assertEquals(3, grants.set(change(target, 2, alice)).getRevision());
          hidden(() -> grants.withGrant(task, () -> fail()));
          assertTrue(grants.withGrant(task.toBuilder().setRevision(3).build(), () -> true));
          var reassigned = grants.set(change(target, 3, bob));
          assertEquals(reassigned, grants.check(bob, target));
          hidden(() -> grants.check(alice, target));
          hidden(() -> grants.withGrant(task.toBuilder().setRevision(3).build(), () -> fail()));
        });
    UUID other = UUID.randomUUID();
    TenantContext.run(
        other,
        () -> {
          CloudActor otherAdmin = actor(other, SESSION_AUDIENCE_ADMIN);
          assertTrue(grants.list(otherAdmin).isEmpty());
          assertEquals(0, grants.check(otherAdmin, target).getRevision());
          assertEquals(
              0,
              store.tx(
                  () ->
                      store.jdbc.queryForObject(
                          "SELECT count(*) FROM cloud_dsh_grant WHERE tenant_id=?",
                          Integer.class,
                          tenant)));
        });
  }

  @Test
  void portalOnlySeesItsOwnMembershipAndUnrelatedWritesDoNotFenceIt() {
    var a = shared(alice);
    var b = shared(bob);
    var personal = target();
    TenantContext.run(
        tenant,
        () -> {
          var mine = grants.set(change(personal, 0, a));
          var empty = grants.setSharing(sharing(0).setMultiUser(true).build());
          assertTrue(empty.getMultiUser());
          assertEquals(0, empty.getSharedMemberIdsCount());
          assertEquals(List.of(mine), grants.list(a));
          hidden(() -> grants.check(b, target));
          var first = grants.setSharing(sharing(1).setAddMemberId(a.getAccountId()).build());
          assertEquals(List.of(a.getAccountId()), first.getSharedMemberIdsList());
          var task =
              TaskIdentityRequest.newBuilder().setActor(a).setTarget(target).setRevision(2).build();
          assertTrue(grants.withGrant(task, () -> true));
          var second = grants.setSharing(sharing(2).setAddMemberId(b.getAccountId()).build());
          assertEquals(3, second.getRevision());
          assertTrue(second.getMemberId().isEmpty());
          assertEquals(
              Set.of(a.getAccountId(), b.getAccountId()),
              Set.copyOf(second.getSharedMemberIdsList()));
          assertEquals(second, grants.check(admin, target));
          var view = grants.check(a, target);
          assertEquals(2, view.getRevision());
          assertTrue(view.getMultiUser());
          assertEquals(a.getAccountId(), view.getMemberId());
          assertEquals(0, view.getSharedMemberIdsCount());
          assertEquals(Set.of(mine, view), Set.copyOf(grants.list(a)));
          assertEquals(List.of(grants.check(b, target)), grants.list(b));
          assertEquals(0, grants.list(b).getFirst().getSharedMemberIdsCount());
          assertEquals(3, grants.check(b, target).getRevision());
          assertTrue(grants.withGrant(task, () -> true));
          hidden(() -> grants.withGrant(task.toBuilder().setActor(b).build(), () -> fail()));
          hidden(() -> grants.withGrant(task.toBuilder().setRevision(3).build(), () -> fail()));
          // An older gateway must not open shared access as an exclusive lease.
          assertEquals(List.of(mine), grants.list(alice));
          hidden(() -> grants.check(alice, target));
          hidden(() -> grants.withGrant(task.toBuilder().setActor(alice).build(), () -> fail()));
          grants.setSharing(sharing(3).setRemoveMemberId(a.getAccountId()).build());
          assertEquals(List.of(mine), grants.list(a));
          hidden(() -> grants.withGrant(task, () -> fail()));
          var other = task.toBuilder().setActor(b).setRevision(3).build();
          assertTrue(grants.withGrant(other, () -> true));
          grants.setSharing(sharing(4).setAddMemberId(a.getAccountId()).build());
          assertEquals(5, grants.check(a, target).getRevision());
          hidden(() -> grants.withGrant(task, () -> fail()));
          assertTrue(grants.withGrant(other, () -> true));
          var closed = grants.setSharing(sharing(5).setMultiUser(false).build());
          assertFalse(closed.getMultiUser());
          assertEquals(0, closed.getSharedMemberIdsCount());
          hidden(() -> grants.check(a, target));
          hidden(() -> grants.withGrant(other, () -> fail()));
          assertEquals(7, grants.set(change(target, 6, a)).getRevision());
          assertEquals(7, grants.check(alice, target).getRevision());
          hidden(() -> grants.withGrant(task, () -> fail()));
        });
  }

  @Test
  void previousPlatformCannotReportARevocationWhileTheSharedListSurvives() {
    TenantContext.run(
        tenant,
        () -> {
          grants.setSharing(sharing(0).setMultiUser(true).build());
          assertEquals(0, previousAssignment(1, bob));
          var active = grants.setSharing(sharing(1).setAddMemberId(alice.getAccountId()).build());
          assertEquals(0, previousAssignment(2, null));
          assertEquals(0, previousAssignment(2, bob));
          assertEquals(active, grants.check(admin, target));
          assertEquals(2, grants.check(shared(alice), target).getRevision());
          hidden(() -> grants.check(shared(bob), target));
          grants.setSharing(sharing(2).setMultiUser(false).build());
          hidden(() -> grants.check(shared(alice), target));
          assertEquals(1, previousAssignment(3, bob));
          assertEquals(4, grants.check(bob, target).getRevision());
          assertEquals(1, previousAssignment(4, null));
          hidden(() -> grants.check(bob, target));
        });
  }

  // Exact UPDATE used by the previous platform, which knows only member_id.
  private int previousAssignment(long revision, CloudActor recipient) {
    return store.tx(
        () ->
            store.jdbc.update(
                """
        UPDATE cloud_dsh_grant SET member_id=?,revision=revision+1
        WHERE tenant_id=? AND instance_id=? AND deployment_id=? AND revision=?
        """,
                recipient == null ? null : UUID.fromString(recipient.getAccountId()),
                tenant,
                UUID.fromString(target.getInstanceId()),
                target.getDeploymentId(),
                revision));
  }

  @Test
  void modeChangesAreExplicitAndDisabledMembersCanBeRemoved() {
    TenantContext.run(
        tenant,
        () -> {
          var enable = sharing(0).setMultiUser(true);
          assertEquals(
              CommonErrors.FORBIDDEN,
              assertThrows(
                      AurigaException.class,
                      () -> grants.setSharing(enable.clone().setActor(shared(alice)).build()))
                  .errorCode());
          assertEquals(
              CommonErrors.VALIDATION_FAILED,
              assertThrows(AurigaException.class, () -> grants.setSharing(sharing(0).build()))
                  .errorCode());
          conflict(
              () -> grants.setSharing(sharing(0).setAddMemberId(alice.getAccountId()).build()));
          grants.set(change(target, 0, alice));
          conflict(() -> grants.setSharing(sharing(1).setMultiUser(true).build()));
          grants.set(change(target, 1, null));
          grants.setSharing(sharing(2).setMultiUser(true).build());
          conflict(() -> grants.set(change(target, 3, alice)));
          conflict(() -> grants.set(change(target, 3, null)));
          conflict(() -> grants.setSharing(sharing(3).setMultiUser(true).build()));
          conflict(
              () -> grants.setSharing(sharing(2).setAddMemberId(alice.getAccountId()).build()));
          hidden(
              () ->
                  grants.setSharing(
                      sharing(3).setAddMemberId(UUID.randomUUID().toString()).build()));
          grants.setSharing(sharing(3).setAddMemberId(alice.getAccountId()).build());
          conflict(
              () -> grants.setSharing(sharing(4).setAddMemberId(alice.getAccountId()).build()));
          conflict(
              () -> grants.setSharing(sharing(4).setRemoveMemberId(bob.getAccountId()).build()));
          when(org.member(tenant, UUID.fromString(alice.getAccountId()))).thenReturn(null);
          hidden(() -> grants.check(shared(alice), target));
          assertEquals(
              5,
              grants
                  .setSharing(sharing(4).setRemoveMemberId(alice.getAccountId()).build())
                  .getRevision());
          hidden(() -> grants.setSharing(sharing(5).setAddMemberId(alice.getAccountId()).build()));
          assertEquals(0, grants.check(admin, target).getSharedMemberIdsCount());
        });
  }

  private static void conflict(Runnable work) {
    assertEquals(
        CommonErrors.PRECONDITION_FAILED,
        assertThrows(AurigaException.class, work::run).errorCode());
  }

  @Test
  void allUsersPreservesExplicitMembersAndRevokesOnlyImplicitGrants() {
    var a = shared(alice);
    var b = shared(bob);
    TenantContext.run(
        tenant,
        () -> {
          conflict(() -> grants.setSharing(sharing(0).setAllUsers(true).build()));
          grants.setSharing(sharing(0).setMultiUser(true).build());
          grants.setSharing(sharing(1).setAddMemberId(a.getAccountId()).build());
          var all = grants.setSharing(sharing(2).setAllUsers(true).build());
          assertTrue(all.getAllUsers());
          assertEquals(List.of(a.getAccountId()), all.getSharedMemberIdsList());
          assertEquals(2, grants.check(a, target).getRevision());
          assertFalse(grants.check(b, target).getAllUsers());
          assertEquals(3, grants.list(b).getFirst().getRevision());
          hidden(() -> grants.check(bob, target));
          var task =
              TaskIdentityRequest.newBuilder().setActor(b).setTarget(target).setRevision(3).build();
          assertTrue(grants.withGrant(task, () -> true));
          conflict(() -> grants.setSharing(sharing(3).setRemoveMemberId(a.getAccountId()).build()));
          grants.setSharing(sharing(3).setAllUsers(false).build());
          hidden(() -> grants.check(b, target));
          hidden(() -> grants.withGrant(task, () -> fail()));
          assertEquals(2, grants.check(a, target).getRevision());
          grants.setSharing(sharing(4).setAllUsers(true).build());
          hidden(() -> grants.withGrant(task, () -> fail()));
          when(org.member(tenant, UUID.fromString(b.getAccountId()))).thenReturn(null);
          hidden(() -> grants.check(b, target));
          hidden(() -> grants.withGrant(task.toBuilder().setRevision(5).build(), () -> fail()));
          grants.setSharing(sharing(5).setMultiUser(false).build());
          hidden(() -> grants.check(a, target));
        });
  }

  private static CloudActor shared(CloudActor actor) {
    return actor.toBuilder().setSupportsShared(true).build();
  }

  private SetSharingRequest.Builder sharing(long revision) {
    return SetSharingRequest.newBuilder()
        .setTarget(target)
        .setActor(shared(admin))
        .setExpectedRevision(revision);
  }

  @Test
  void twoAdministratorsEditingTheSameMemberListMustRefreshAfterOneWins() throws Exception {
    TenantContext.run(tenant, () -> grants.setSharing(sharing(0).setMultiUser(true).build()));
    var start = new CyclicBarrier(2);
    try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
      var left =
          executor.submit(
              () ->
                  race(
                      start,
                      () ->
                          grants.setSharing(
                              sharing(1).setAddMemberId(alice.getAccountId()).build())));
      var right =
          executor.submit(
              () ->
                  race(
                      start,
                      () ->
                          grants.setSharing(
                              sharing(1).setAddMemberId(bob.getAccountId()).build())));
      assertEquals(
          Set.of("ok", "common.precondition_failed"),
          Set.of(left.get(10, TimeUnit.SECONDS), right.get(10, TimeUnit.SECONDS)));
    }
    TenantContext.run(
        tenant,
        () -> {
          var after = grants.check(admin, target);
          assertEquals(2, after.getRevision());
          assertEquals(1, after.getSharedMemberIdsCount());
          assertEquals(
              2,
              store.tx(
                  () ->
                      store.jdbc.queryForObject(
                          "SELECT count(*) FROM outbox_event WHERE tenant_id=? AND event_type='audit.recorded'",
                          Integer.class,
                          tenant)));
        });
    UUID other = UUID.randomUUID();
    TenantContext.run(
        other,
        () -> {
          assertTrue(grants.list(shared(actor(other, SESSION_AUDIENCE_ADMIN))).isEmpty());
          assertEquals(
              CommonErrors.FORBIDDEN,
              assertThrows(
                      AurigaException.class,
                      () -> grants.setSharing(sharing(2).setMultiUser(false).build()))
                  .errorCode());
        });
  }

  @Test
  void sharedTaskIssuanceHoldsTheGrantUntilCommit() {
    TenantContext.run(
        tenant,
        () -> {
          grants.setSharing(sharing(0).setMultiUser(true).build());
          grants.setSharing(sharing(1).setAddMemberId(alice.getAccountId()).build());
          var task =
              TaskIdentityRequest.newBuilder()
                  .setActor(shared(alice))
                  .setTarget(target)
                  .setRevision(2)
                  .build();
          assertTrue(grants.withGrant(task, this::assertLockedInAnotherTransaction));
          grants.setSharing(sharing(2).setRemoveMemberId(alice.getAccountId()).build());
          hidden(() -> grants.withGrant(task, () -> fail()));
        });
  }

  private boolean assertLockedInAnotherTransaction() {
    try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
      var conflict = executor.submit(() -> TenantContext.run(tenant, this::assertUpdateBlocked));
      assertDoesNotThrow(
          () -> {
            conflict.get(10, TimeUnit.SECONDS);
          });
    }
    return true;
  }

  private void assertUpdateBlocked() {
    var locked =
        assertThrows(
            org.springframework.dao.DataAccessException.class,
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForObject(
                            "SELECT id FROM cloud_dsh_grant WHERE tenant_id=? AND instance_id=? FOR UPDATE NOWAIT",
                            UUID.class,
                            tenant,
                            UUID.fromString(target.getInstanceId()))));
    // Check PostgreSQL's lock_not_available independently of Spring's exception translation.
    var cause = assertInstanceOf(java.sql.SQLException.class, locked.getMostSpecificCause());
    assertEquals("55P03", cause.getSQLState());
  }

  @Test
  void concurrentInitialAndSubsequentWritesOnlyCommitOneRevisionAndAudit() throws Exception {
    for (int revision : List.of(0, 1)) {
      var start = new CyclicBarrier(2);
      try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
        var left =
            executor.submit(() -> race(start, () -> grants.set(change(target, revision, alice))));
        var right =
            executor.submit(() -> race(start, () -> grants.set(change(target, revision, bob))));
        assertEquals(
            Set.of("ok", "common.precondition_failed"),
            Set.of(left.get(10, TimeUnit.SECONDS), right.get(10, TimeUnit.SECONDS)));
      }
    }
    TenantContext.run(
        tenant,
        () -> {
          assertEquals(2, grants.check(admin, target).getRevision());
          grants.set(change(target, 2, null));
          var rows =
              store.tx(
                  () ->
                      store.jdbc.queryForList(
                          "SELECT envelope::jsonb->'data' FROM outbox_event WHERE tenant_id=? AND event_type='audit.recorded' AND subject_key=? ORDER BY seq",
                          String.class,
                          tenant,
                          target.getInstanceId()));
          assertEquals(3, rows.size());
          var last = JsonMapper.builder().build().readTree(rows.getLast());
          assertEquals("workspace.cloud_dsh.revoke", last.path("action").asString());
          assertEquals(admin.getAccountId(), last.path("actor").path("id").asString());
          assertEquals(target.getInstanceId(), last.path("target").path("id").asString());
          assertEquals(3, last.path("details").path("revision").asLong());
          assertEquals(
              target.getDeploymentId(), last.path("details").path("deploymentId").asString());
        });
  }

  @Test
  void anAuditFailureRollsBackTheGrant() {
    var unavailable =
        new CloudDshService(
            store,
            org,
            entry -> {
              throw new IllegalStateException();
            });
    TenantContext.run(
        tenant,
        () -> {
          assertThrows(
              IllegalStateException.class, () -> unavailable.set(change(target, 0, alice)));
          assertEquals(0, grants.check(admin, target).getRevision());
          assertThrows(
              IllegalStateException.class,
              () -> unavailable.setSharing(sharing(0).setMultiUser(true).build()));
          assertEquals(0, grants.check(admin, target).getRevision());
          var initial = grants.setSharing(sharing(0).setMultiUser(true).build());
          assertThrows(
              IllegalStateException.class,
              () ->
                  unavailable.setSharing(sharing(1).setAddMemberId(alice.getAccountId()).build()));
          assertEquals(initial, grants.check(admin, target));
        });
  }

  private String race(CyclicBarrier start, Runnable edit) throws Exception {
    start.await(5, TimeUnit.SECONDS);
    try {
      TenantContext.run(tenant, edit);
      return "ok";
    } catch (AurigaException e) {
      return e.errorCode().code();
    }
  }

  private SetAccessRequest change(CloudTarget instance, long revision, CloudActor member) {
    return SetAccessRequest.newBuilder()
        .setActor(admin)
        .setExpectedRevision(revision)
        .setTarget(instance)
        .setMemberId(member == null ? "" : member.getAccountId())
        .build();
  }

  private static CloudTarget target() {
    return CloudTarget.newBuilder()
        .setInstanceId(UUID.randomUUID().toString())
        .setDeploymentId("a".repeat(64))
        .build();
  }

  private static CloudActor actor(UUID tenant, SessionAudience audience) {
    return CloudActor.newBuilder()
        .setTenantId(tenant.toString())
        .setAccountId(UUID.randomUUID().toString())
        .setSessionId(UUID.randomUUID().toString())
        .setAudience(audience)
        .build();
  }

  private static void hidden(Runnable work) {
    assertEquals(
        CommonErrors.NOT_FOUND, assertThrows(AurigaException.class, work::run).errorCode());
  }
}
