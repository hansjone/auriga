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
    CommonMigrations.serviceFlyway(
            Flyway.configure()
                .dataSource(roles.owner().dataSource())
                .schemas("workspace")
                .defaultSchema("workspace")
                .locations("classpath:db/workspace")
                .load())
        .migrate();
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
  void concurrentInitialAndSubsequentWritesOnlyCommitOneRevisionAndAudit() throws Exception {
    for (int revision : List.of(0, 1)) {
      var start = new CyclicBarrier(2);
      try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
        var left = executor.submit(() -> race(start, revision, alice));
        var right = executor.submit(() -> race(start, revision, bob));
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
        });
  }

  private String race(CyclicBarrier start, int revision, CloudActor member) throws Exception {
    start.await(5, TimeUnit.SECONDS);
    try {
      TenantContext.run(tenant, () -> grants.set(change(target, revision, member)));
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
