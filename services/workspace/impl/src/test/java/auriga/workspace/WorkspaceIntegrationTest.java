package auriga.workspace;

import static org.junit.jupiter.api.Assertions.*;

import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.events.*;
import auriga.common.observability.EventMetrics;
import auriga.common.persistence.*;
import auriga.common.security.*;
import auriga.contracts.node.v1.*;
import auriga.contracts.org.v1.*;
import auriga.contracts.resource.v1.*;
import auriga.org.web.model.WorkspacePolicy;
import auriga.testsupport.PostgresExtension;
import auriga.workspace.api.WorkspaceInputs;
import auriga.workspace.app.*;
import auriga.workspace.domain.*;
import auriga.workspace.grpc.*;
import auriga.workspace.persistence.NodeSessionLease;
import auriga.workspace.persistence.WorkspaceStore;
import auriga.workspace.web.model.HeartbeatRequest;
import auriga.workspace.web.model.HeartbeatRequestActivity;
import auriga.workspace.web.model.HeartbeatRequestHealth;
import com.google.protobuf.ByteString;
import io.grpc.*;
import io.grpc.netty.shaded.io.grpc.netty.*;
import io.grpc.stub.StreamObserver;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.ByteArrayInputStream;
import java.nio.file.*;
import java.security.KeyPair;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.jdbc.core.JdbcTemplate;

/** Real PostgreSQL + TLS gRPC fake node using only the generated protobuf protocol. */
@ExtendWith({PostgresExtension.class, auriga.testsupport.NatsExtension.class})
class WorkspaceIntegrationTest {
  static WorkspaceStore store;
  @TempDir Path directory;
  final UUID tenant = UuidV7.next(), owner = UuidV7.next();
  final MutableClock clock = new MutableClock();
  WorkspaceService service;
  WorkspaceCrypto managedCrypto;
  NodeEnrollment enrollment;
  NodeSessions sessions;
  NodeCa ca;
  KeyPair caKey;
  WorkspaceInputs inputs;
  final WorkspacePolicy policy = new WorkspacePolicy().maxConcurrentStarts(1);
  InstanceQuota quota =
      InstanceQuota.newBuilder().setMaxInstances(1).setAlwaysOnAllowed(true).build();
  MemberStatus memberStatus = MemberStatus.MEMBER_STATUS_ACTIVE;

  @BeforeAll
  static void database() {
    var roles =
        PostgresExtension.serviceRoles(
            WorkspaceIntegrationTest.class, "workspace_owner", "workspace_app", "workspace");
    CommonMigrations.migrate(roles.owner().dataSource(), "workspace");
    CommonMigrations.serviceFlyway(
            Flyway.configure()
                .dataSource(roles.owner().dataSource())
                .schemas("workspace")
                .defaultSchema("workspace")
                .locations("classpath:db/workspace")
                .load())
        .migrate();
    store =
        new WorkspaceStore(
            new JdbcTemplate(roles.runtime().dataSource()),
            new TenantTransactionManager(roles.runtime().dataSource()));
  }

  @BeforeEach
  void setup() throws Exception {
    // Independent tenants exercise RLS without resetting shared fixtures through a privileged role.
    caKey = TestPki.key();
    ca = new NodeCa(TestPki.ca(caKey, clock.instant()), caKey.getPrivate(), clock);
    var template =
        InstanceSpec.newBuilder()
            .setRuntime(RuntimeKind.RUNTIME_KIND_DOCKER)
            .setResources(
                Resources.newBuilder()
                    .setCpuMillis(1000)
                    .setMemoryMb(512)
                    .setDiskGb(1)
                    .setPids(128))
            .setDsh(
                DshRuntime.newBuilder()
                    .setVersion("1.0.0")
                    .setArtifactId("dsh-test")
                    .setImage("example.com/dsh@sha256:" + "0".repeat(64))
                    .setReleaseEnvelope(
                        RuntimeReleaseEnvelope.newBuilder()
                            .setSchemaVersion(1)
                            .setPurpose("dsh_runtime")
                            .setName("dsh")
                            .setArtifactId("dsh-test")
                            .setDshVersion("1.0.0")
                            .setOs("linux")
                            .setArch("amd64")
                            .setImageDigest("sha256:" + "0".repeat(64))
                            .setReleaseSequence(1)
                            .setIssuedAt(
                                com.google.protobuf.Timestamp.newBuilder().setSeconds(1792713600))
                            .setSignature(
                                RuntimeReleaseSignature.newBuilder()
                                    .setAlg("Ed25519")
                                    .setKid("test-root")
                                    .setValue(
                                        Base64.getUrlEncoder()
                                            .withoutPadding()
                                            .encodeToString(new byte[64])))))
            .setProfile(Profile.newBuilder().setListenPort(7860))
            .build();
    inputs =
        new WorkspaceInputs() {
          public Member member(UUID tid, UUID id) {
            return Member.newBuilder()
                .setAccountId(id.toString())
                .setTenantId(tid.toString())
                .setStatus(memberStatus)
                .setDisplayName("alice")
                .setMemberType(MemberType.MEMBER_TYPE_MEMBER)
                .build();
          }

          public InstanceQuota quota(UUID tid, UUID id) {
            return quota;
          }

          public WorkspacePolicy policy(UUID tid) {
            return policy;
          }
        };
    managedCrypto = new WorkspaceCrypto(WorkspaceCrypto.random(32));
    service =
        new WorkspaceService(
            store,
            inputs,
            new WorkspaceTemplates(List.of(template)),
            managedCrypto,
            new OutboxEventPublisher(
                store.jdbc,
                "workspace",
                "workspace",
                new EventSchemas(),
                WorkspaceService.JSON,
                clock,
                () -> {}),
            clock);
    enrollment = new NodeEnrollment(store, ca, clock, "https://127.0.0.1:7443", List.of());
    sessions = new NodeSessions(enrollment, service);
  }

  @AfterEach
  void close() {
    sessions.close();
  }

  @Test
  void sharedMaintenanceHoldBlocksLegacyOpenRestartDispatchCredentialsAndAdminDeletion() {
    UUID id = TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    String oldToken =
        store.in(
            tenant,
            () ->
                new String(
                    managedCrypto.decrypt(
                        (byte[]) store.instance(id).get("token_encrypted"), tenant + "/" + id),
                    java.nio.charset.StandardCharsets.UTF_8));
    var port =
        new auriga.workspace.api.SharedDshAuthority.Inputs() {
          public void requireMember(UUID t, UUID m) {}

          public void requireSession(UUID t, UUID m, UUID session) {}

          public String authorizationSetDigest(UUID t, UUID m) {
            return "sha256:" + "a".repeat(64);
          }

          public SharedDshResourceView resourceView(SharedDshBinding binding) {
            throw new UnsupportedOperationException();
          }

          public void requirePlacementWrite(UUID t, UUID actor, UUID session, long now) {}
        };
    var placements = new SharedDshPlacements(store, port, b -> true, clock);
    var maintenance = new SharedDshMaintenance(store, placements, port, clock);
    var browser = new SharedDshAdmin(store, placements, maintenance, port, clock);
    browser.memberDirectory(inputs);
    assertEquals(
        1,
        TenantContext.call(tenant, () -> browser.candidates("ALICE", 50, 0, null))
            .body()
            .get("total"));
    assertEquals(
        0,
        TenantContext.call(UUID.randomUUID(), () -> browser.candidates("", 50, 0, null))
            .body()
            .get("total"));
    long cutoff = clock.instant().getEpochSecond() + 60;
    UUID session = UUID.randomUUID();
    var choices =
        new SharedDshAdmin.PlanRequest(
            List.of(new SharedDshAdmin.Member(owner, id, "shared")), "maintenance", cutoff);
    var saved =
        TenantContext.call(
            tenant, () -> browser.save(owner, session, null, choices, "create", null));
    UUID batch = UUID.fromString(saved.body().get("planId").toString());
    assertEquals("draft", saved.body().get("state"));
    assertEquals(cutoff, saved.body().get("exportUntil"));
    var history = TenantContext.call(tenant, browser::plans);
    assertEquals(
        batch, ((List<Map<String, Object>>) history.body().get("items")).getFirst().get("planId"));
    assertThrows(
        AurigaException.class,
        () ->
            TenantContext.call(
                tenant, () -> browser.start(owner, session, batch, "early", saved.etag())));
    assertFalse(store.in(tenant, () -> (boolean) store.instance(id).get("shared_rebuild_hold")));
    clock.now = clock.instant().plusSeconds(61);
    assertEquals(saved.etag(), TenantContext.call(tenant, () -> browser.plan(batch)).etag());
    assertFalse(store.in(tenant, () -> (Boolean) store.instance(id).get("shared_rebuild_hold")));
    var replaced =
        TenantContext.call(
            tenant, () -> browser.save(owner, session, batch, choices, "update", saved.etag()));
    assertNotEquals(saved.etag(), replaced.etag());
    assertThrows(
        AurigaException.class,
        () ->
            TenantContext.call(
                tenant, () -> browser.start(owner, session, batch, "stale", saved.etag())));
    var started =
        TenantContext.call(
            tenant, () -> browser.start(owner, session, batch, "start", replaced.etag()));
    assertEquals("running", started.body().get("state"));
    assertEquals(
        "alice",
        ((List<Map<String, Object>>) started.body().get("members")).getFirst().get("displayName"));
    assertEquals(
        cutoff,
        store
            .in(
                tenant,
                () ->
                    store.jdbc.queryForObject(
                        "SELECT export_until FROM shared_dsh_maintenance WHERE tenant_id=? AND batch_id=?",
                        Long.class,
                        tenant,
                        batch))
            .longValue());
    assertEquals(
        started.etag(),
        TenantContext.call(
                tenant, () -> browser.start(owner, session, batch, "start", replaced.etag()))
            .etag());
    assertThrows(
        AurigaException.class,
        () ->
            TenantContext.call(
                tenant,
                () ->
                    browser.save(
                        owner,
                        session,
                        batch,
                        choices,
                        "update-after-start",
                        TenantContext.call(tenant, () -> browser.plan(batch)).etag())));
    assertThrows(
        AurigaException.class, () -> TenantContext.call(tenant, () -> service.open(owner)));
    assertThrows(
        AurigaException.class,
        () -> TenantContext.call(tenant, () -> service.operate(id, actor(), "restart")));
    assertThrows(
        AurigaException.class,
        () -> TenantContext.call(tenant, () -> service.authenticateInstance(oldToken)));
    var admin = new WorkspaceAdmin(service, inputs);
    assertThrows(
        AurigaException.class,
        () -> TenantContext.run(tenant, () -> admin.delete(id, true, owner)));
    assertThrows(
        AurigaException.class,
        () ->
            TenantContext.call(
                tenant, () -> admin.patch(id, WorkspaceService.JSON.createObjectNode(), null)));
    long generation =
        store.in(tenant, () -> ((Number) store.instance(id).get("generation")).longValue());
    TenantContext.run(tenant, () -> service.tickTenant());
    assertEquals(
        generation,
        store.in(tenant, () -> ((Number) store.instance(id).get("generation")).longValue()));
    assertTrue(store.in(tenant, () -> service.dispatchable(store.instance(id))));
    assertEquals(
        DesiredState.DESIRED_STATE_STOPPED,
        store.in(tenant, () -> WorkspaceService.spec(store.instance(id)).getDesired()));
    var authority = new WorkspaceManagedBindings(store, inputs);
    assertFalse(
        TenantContext.call(
                tenant,
                () ->
                    authority.get(
                        auriga.contracts.workspace.v1.GetManagedInstanceBindingRequest.newBuilder()
                            .setTenantId(tenant.toString())
                            .setInstanceId(id.toString())
                            .build()))
            .getActive());
    var unavailableShared = org.mockito.Mockito.mock(SharedDshPlacements.class);
    org.mockito.Mockito.doThrow(new IllegalStateException("authority outage"))
        .when(unavailableShared)
        .recover();
    service.sharedPlacements(unavailableShared);
    assertDoesNotThrow(() -> TenantContext.run(tenant, service::tickTenant));
    org.mockito.Mockito.verify(unavailableShared).recover();
    service.sharedPlacements(placements);
    var migration =
        TenantContext.call(tenant, () -> maintenance.progress(owner, session, batch)).getFirst();
    clock.now = clock.instant().plusSeconds(31);
    TenantContext.run(tenant, () -> service.tickTenant());
    assertEquals(
        "blocked",
        TenantContext.call(tenant, () -> maintenance.progress(owner, session, batch))
            .getFirst()
            .operationState());
    assertTrue(
        store.in(
                tenant,
                () ->
                    store.jdbc.queryForObject(
                        "SELECT count(*) FROM shared_dsh_pool_stop WHERE tenant_id=? AND id=?",
                        Long.class,
                        tenant,
                        migration.operation()))
            > 0);
  }

  @ParameterizedTest
  @ValueSource(strings = {"plugin", "skill"})
  void catalogAssignmentsGateNewAndUpdatedSpecsAndRemoveRevokedRequirements(String kind)
      throws Exception {
    new RecoveryControl(tenant);
    policy.setAllowPersonalPlugins(false);
    var required =
        unifiedReviewRef("required", false).toBuilder()
            .setIdentity(
                unifiedReviewRef("identity", false).getIdentity().toBuilder().setKind(kind))
            .setInstallationMode("required")
            .build();
    var defaults =
        unifiedReviewRef("default", false).toBuilder().setInstallationMode("default").build();
    var install =
        UnifiedSelection.newBuilder()
            .setIdentity(required.getIdentity())
            .setAction("install")
            .build();
    var installDefault = install.toBuilder().setIdentity(defaults.getIdentity()).build();
    var answer =
        new java.util.concurrent.atomic.AtomicReference<>(
            ResolveUnifiedResourcesResponse.newBuilder()
                .setSelectionRevision(1)
                .addResources(required)
                .addResources(defaults)
                .addSelections(install)
                .addSelections(installDefault)
                .setAllowPersonalPlugins(false)
                .setRevocations(unifiedReviewRevocations())
                .build());
    var instanceId = new java.util.concurrent.atomic.AtomicReference<UUID>();
    var assignmentCalls = new java.util.concurrent.atomic.AtomicInteger();
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              if (!request.getInstanceId().equals(String.valueOf(instanceId.get())))
                throw new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
              assertEquals(tenant.toString(), request.getTenantId());
              assertEquals(owner.toString(), request.getOwnerId());
              if (request.getSynchronizeAssignments()) assignmentCalls.incrementAndGet();
              if (!request.getSynchronizeAssignments()) {
                assertEquals(answer.get().getSelectionRevision(), request.getSelectionRevision());
                assertEquals(answer.get().getSelectionsList(), request.getSelectionsList());
              }
              return answer.get();
            },
            true)) {
      UUID instance =
          TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
      instanceId.set(instance);
      assertFalse(store.in(tenant, () -> service.dispatchable(store.instance(instance))));
      assertEquals(0, resources.snapshot(tenant, instance).spec().getUnifiedResourcesCount());
      resources.reconcile();
      var first = resources.snapshot(tenant, instance).spec();
      assertEquals(1, first.getResourceSelectionRevision());
      assertEquals(List.of(required, defaults), first.getUnifiedResourcesList());
      assertFalse(first.getAllowPersonalPlugins());
      assertFalse(store.in(tenant, () -> service.dispatchable(store.instance(instance))));
      resources.reconcile();
      assertTrue(store.in(tenant, () -> service.dispatchable(store.instance(instance))));
      int checkedCalls = assignmentCalls.get();
      policy.setAllowPersonalPlugins(true);
      resources.reconcile();
      assertTrue(resources.snapshot(tenant, instance).spec().getAllowPersonalPlugins());
      assertEquals(checkedCalls, assignmentCalls.get());
      policy.setAllowPersonalPlugins(false);
      resources.reconcile();
      assertFalse(resources.snapshot(tenant, instance).spec().getAllowPersonalPlugins());
      assertEquals(checkedCalls, assignmentCalls.get());
      assertThrows(
          AurigaException.class,
          () -> resources.apply(tenant, instance, UUID.randomUUID(), 2, List.of(install)));
      assertThrows(AurigaException.class, () -> resources.snapshot(UUID.randomUUID(), instance));
      policy.setAllowPersonalPlugins(true);
      TenantContext.run(
          tenant,
          () ->
              store.tx(
                  () -> {
                    var row = store.instance(instance);
                    service.saveSpec(row, UnifiedSpec.bump(WorkspaceService.spec(row)));
                    return null;
                  }));
      assertFalse(store.in(tenant, () -> service.dispatchable(store.instance(instance))));
      answer.set(answer.get().toBuilder().clearSelections().setAllowPersonalPlugins(true).build());
      resources.reconcile();
      assertTrue(resources.snapshot(tenant, instance).spec().getAllowPersonalPlugins());
      assertTrue(store.in(tenant, () -> service.dispatchable(store.instance(instance))));
      var removed =
          required.toBuilder()
              .setInstallationMode("optional")
              .setInstallationRevision(2)
              .setEnabled(false)
              .setDesiredState(UnifiedResourceDesiredState.UNIFIED_RESOURCE_DESIRED_STATE_REMOVED)
              .build();
      answer.set(
          answer.get().toBuilder()
              .setSelectionRevision(2)
              .clearResources()
              .addResources(removed)
              .addResources(defaults)
              .addSelections(install.toBuilder().setAction("remove"))
              .build());
      resources.handle(
          new ReceivedEvent(
              UuidV7.next(),
              "resource.catalog_assignment_changed",
              "auriga/resource",
              instance.toString(),
              clock.instant(),
              tenant,
              "1",
              null,
              WorkspaceService.JSON.createObjectNode()));
      assertFalse(store.in(tenant, () -> service.dispatchable(store.instance(instance))));
      resources.reconcile();
      var after = resources.snapshot(tenant, instance).spec();
      assertEquals(2, after.getResourceSelectionRevision());
      assertEquals(removed, after.getUnifiedResources(0));
      assertEquals(defaults, after.getUnifiedResources(1));
      assertTrue(
          store.in(tenant, () -> service.dispatchable(store.instance(instance))),
          "security removal must bypass the outstanding catalog policy check");
      resources.reconcile();
      assertTrue(store.in(tenant, () -> service.dispatchable(store.instance(instance))));
      answer.set(answer.get().toBuilder().setAssignmentRetryRequired(true).build());
      resources.handle(
          new ReceivedEvent(
              UuidV7.next(),
              "resource.catalog_assignment_changed",
              "auriga/resource",
              instance.toString(),
              clock.instant(),
              tenant,
              "1",
              null,
              WorkspaceService.JSON.createObjectNode()));
      resources.reconcile();
      assertTrue(
          store.in(tenant, () -> service.dispatchable(store.instance(instance))),
          "a package-local retry must release the instance-wide catalog gate");
      int retryCalls = assignmentCalls.get();
      resources.reconcile();
      assertTrue(assignmentCalls.get() > retryCalls);
      assertTrue(store.in(tenant, () -> service.dispatchable(store.instance(instance))));
      answer.set(answer.get().toBuilder().setAssignmentRetryRequired(false).build());
      resources.reconcile();
      int recoveredCalls = assignmentCalls.get();
      resources.reconcile();
      assertEquals(recoveredCalls, assignmentCalls.get());
      store.in(
          tenant,
          () -> {
            var row = store.instance(instance);
            service.saveSpec(row, UnifiedSpec.bump(WorkspaceService.spec(row)));
            return null;
          });
      assertFalse(store.in(tenant, () -> service.dispatchable(store.instance(instance))));
      resources.revoke(
          tenant, instance, unifiedReviewRevocations().toBuilder().setRevision(2).build());
      var revocationDelivery =
          store.in(tenant, () -> service.dispatchSpec(store.instance(instance)));
      assertNotNull(
          revocationDelivery, "revocation delivery cannot wait for assignment reconciliation");
      assertEquals(2, revocationDelivery.getResourceRevocations(0).getRevision());
      assertFalse(
          store.in(tenant, () -> service.dispatchable(store.instance(instance))),
          "the unchecked full generation remains gated while the safety view is delivered");
    }
  }

  @Test
  void uncheckedOrdinaryUpdateCannotRideSafetyDispatch() throws Exception {
    new RecoveryControl(tenant);
    policy.setAllowPersonalPlugins(false);
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              throw new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
            },
            true)) {
      UUID instance =
          TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
      var running = unifiedReviewRef("approved", false);
      store.in(
          tenant,
          () -> {
            store.lock();
            var row = store.instance(instance);
            var approved =
                UnifiedSpec.bump(
                    WorkspaceService.spec(row).toBuilder().addUnifiedResources(running).build());
            service.saveCatalogSpec(row, approved);
            row = store.instance(instance);
            policy.setAllowPersonalPlugins(true);
            var pending =
                UnifiedSpec.bump(
                    WorkspaceService.spec(row).toBuilder()
                        .setDsh(approved.getDsh().toBuilder().setVersion("unreviewed-runtime"))
                        .addUnifiedResources(unifiedReviewRef("unreviewed-plugin", false))
                        .build());
            service.saveSpec(row, pending);
            row = store.instance(instance);
            var list = unifiedReviewRevocations().toBuilder().setRevision(2).build();
            var stopped =
                running.toBuilder()
                    .setEnabled(false)
                    .setInstallationRevision(2)
                    .setDesiredState(
                        UnifiedResourceDesiredState.UNIFIED_RESOURCE_DESIRED_STATE_DISABLED)
                    .build();
            var safety =
                UnifiedSpec.bump(
                    UnifiedSpec.revocations(
                        WorkspaceService.spec(row).toBuilder()
                            .setUnifiedResources(0, stopped)
                            .build(),
                        list,
                        false));
            service.saveSafetySpec(row, safety);
            row = store.instance(instance);
            assertFalse(
                service.dispatchable(row),
                "the full unchecked runtime and plugin must remain gated after revocation");
            var dispatched = service.dispatchSpec(row);
            assertNotNull(
                dispatched, "revocation must still have a separately dispatchable safety view");
            assertEquals(approved.getDsh(), dispatched.getDsh());
            assertFalse(
                dispatched.getAllowPersonalPlugins(),
                "unchecked policy updates must not leak into the safety projection");
            assertEquals(1, dispatched.getUnifiedResourcesCount());
            assertEquals(stopped, dispatched.getUnifiedResources(0));
            assertEquals(list, dispatched.getResourceRevocations(0));
            assertTrue(dispatched.getGeneration() < WorkspaceService.spec(row).getGeneration());
            assertEquals("unreviewed-runtime", WorkspaceService.spec(row).getDsh().getVersion());
            var removed =
                stopped.toBuilder()
                    .setInstallationRevision(3)
                    .setDesiredState(
                        UnifiedResourceDesiredState.UNIFIED_RESOURCE_DESIRED_STATE_REMOVED)
                    .build();
            service.saveSafetySpec(
                row,
                UnifiedSpec.bump(
                    WorkspaceService.spec(row).toBuilder()
                        .setUnifiedResources(0, removed)
                        .build()));
            row = store.instance(instance);
            var removal = service.dispatchSpec(row);
            assertNotNull(removal);
            assertEquals(approved.getDsh(), removal.getDsh());
            assertEquals(List.of(removed), removal.getUnifiedResourcesList());
            assertTrue(removal.getGeneration() > dispatched.getGeneration());
            assertFalse(service.dispatchable(row));
            service.markCatalogChecked(row);
            row = store.instance(instance);
            assertTrue(service.dispatchable(row));
            assertEquals(WorkspaceService.spec(row), service.dispatchSpec(row));
            assertTrue(
                service.dispatchSpec(row).getGeneration() > removal.getGeneration(),
                "normal admission must use a newer generation than the safety-only delivery");
            assertEquals(2, service.dispatchSpec(row).getUnifiedResourcesCount());
            return null;
          });
    }
  }

  @Test
  void safetyOnFreshUncheckedInstanceCannotAdmitOrdinaryContent() throws Exception {
    new RecoveryControl(tenant);
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              throw new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
            },
            true)) {
      UUID instance =
          TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
      store.in(
          tenant,
          () -> {
            store.lock();
            var row = store.instance(instance);
            var safety =
                UnifiedSpec.revocations(
                    WorkspaceService.spec(row), unifiedReviewRevocations(), true);
            service.saveSafetySpec(row, safety);
            row = store.instance(instance);
            assertFalse(service.dispatchable(row));
            assertNull(service.dispatchSpec(row));
            return null;
          });
    }
  }

  @ParameterizedTest
  @ValueSource(booleans = {true, false})
  void safetyProjectionPreservesCredentialsAcrossDesiredStateChanges(boolean candidateRunning)
      throws Exception {
    var control = new RecoveryControl(tenant);
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              throw new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
            },
            true)) {
      UUID instance =
          TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
      store.in(
          tenant,
          () -> {
            store.lock();
            var row = store.instance(instance);
            var approved =
                UnifiedSpec.bump(
                    WorkspaceService.spec(row).toBuilder()
                        .setDesired(
                            candidateRunning
                                ? DesiredState.DESIRED_STATE_STOPPED
                                : DesiredState.DESIRED_STATE_RUNNING)
                        .build());
            service.saveCatalogSpec(row, approved);
            row = store.instance(instance);
            service.saveSpec(
                row,
                UnifiedSpec.bump(
                    WorkspaceService.spec(row).toBuilder()
                        .setDesired(
                            candidateRunning
                                ? DesiredState.DESIRED_STATE_RUNNING
                                : DesiredState.DESIRED_STATE_STOPPED)
                        .build()));
            seedSafetyCredentials(
                instance,
                candidateRunning ? "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" : "");
            row = store.instance(instance);
            var before = row;
            service.saveSafetySpec(
                row,
                UnifiedSpec.revocations(
                    WorkspaceService.spec(row), unifiedReviewRevocations(), true));
            row = store.instance(instance);
            assertSafetySideEffectsPreserved(before, row);
            assertFalse((Boolean) row.get("restart_pending"));
            var projected = WorkspaceService.spec(Map.of("spec", row.get("catalog_safety_spec")));
            assertEquals(approved.getDesired(), projected.getDesired());
            assertProjectionSecrets(control, before, projected);
            assertTrue(projected.getGeneration() < WorkspaceService.spec(row).getGeneration());
            assertEquals(
                candidateRunning
                    ? DesiredState.DESIRED_STATE_RUNNING
                    : DesiredState.DESIRED_STATE_STOPPED,
                WorkspaceService.spec(row).getDesired());
            return null;
          });
      if (candidateRunning) {
        control.stream.onNext(
            SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
        var dispatched = control.fake.next().getApply().getSpec();
        assertEquals(DesiredState.DESIRED_STATE_STOPPED, dispatched.getDesired());
        store.in(
            tenant,
            () -> {
              assertProjectionSecrets(control, store.instance(instance), dispatched);
              return null;
            });
      }
    }
  }

  @ParameterizedTest
  @ValueSource(booleans = {true, false})
  void safetyProjectionRestartsOnlyForAdmittedExecutionChange(boolean disableResource)
      throws Exception {
    var control = new RecoveryControl(tenant);
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              throw new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
            },
            true)) {
      UUID instance =
          TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
      var running = unifiedReviewRef("approved", false);
      store.in(
          tenant,
          () -> {
            store.lock();
            var row = store.instance(instance);
            service.saveCatalogSpec(
                row,
                UnifiedSpec.bump(
                    WorkspaceService.spec(row).toBuilder().addUnifiedResources(running).build()));
            row = store.instance(instance);
            service.saveSpec(
                row,
                UnifiedSpec.bump(
                    WorkspaceService.spec(row).toBuilder()
                        .setDsh(
                            WorkspaceService.spec(row).getDsh().toBuilder()
                                .setVersion("unchecked-runtime"))
                        .build()));
            seedSafetyCredentials(instance, null);
            row = store.instance(instance);
            var before = row;
            long history =
                store.jdbc.queryForObject(
                    "SELECT count(*) FROM instance_spec WHERE tenant_id=? AND instance_id=?",
                    Long.class,
                    tenant,
                    instance);
            var disabled =
                running.toBuilder()
                    .setEnabled(false)
                    .setInstallationRevision(2)
                    .setDesiredState(
                        UnifiedResourceDesiredState.UNIFIED_RESOURCE_DESIRED_STATE_DISABLED)
                    .build();
            var next =
                UnifiedSpec.bump(
                    UnifiedSpec.revocations(
                        WorkspaceService.spec(row).toBuilder()
                            .setUnifiedResources(0, disableResource ? disabled : running)
                            .build(),
                        unifiedReviewRevocations(),
                        false));
            service.saveSafetySpec(row, next);
            row = store.instance(instance);
            assertSafetySideEffectsPreserved(before, row);
            assertEquals(disableResource, row.get("restart_pending"));
            assertEquals(
                history + 1,
                store.jdbc.queryForObject(
                    "SELECT count(*) FROM instance_spec WHERE tenant_id=? AND instance_id=?",
                    Long.class,
                    tenant,
                    instance),
                "only the complete candidate belongs in primary spec history");
            assertEquals("unchecked-runtime", WorkspaceService.spec(row).getDsh().getVersion());
            var projected = service.dispatchSpec(row);
            assertNotNull(projected);
            assertNotEquals("unchecked-runtime", projected.getDsh().getVersion());
            assertEquals(disableResource ? disabled : running, projected.getUnifiedResources(0));
            assertProjectionSecrets(control, before, projected);
            return null;
          });
      control.stream.onNext(
          SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
      var dispatched = control.fake.next().getApply().getSpec();
      store.in(
          tenant,
          () -> {
            assertProjectionSecrets(control, store.instance(instance), dispatched);
            return null;
          });
    }
  }

  void seedSafetyCredentials(UUID instance, String startupTrace) {
    store.jdbc.update(
        "UPDATE instance SET managed_credential=?,managed_model_credential=?,managed_credential_version=41,managed_synced_version=41,managed_network_state='ready',phase='running',restart_pending=false,startup_traceparent=? WHERE tenant_id=? AND id=?",
        managedCrypto.encrypt(
            "device-current".getBytes(java.nio.charset.StandardCharsets.UTF_8),
            tenant + "/managed/" + instance),
        managedCrypto.encrypt(
            "model-current".getBytes(java.nio.charset.StandardCharsets.UTF_8),
            tenant + "/managed-model/" + instance),
        startupTrace,
        tenant,
        instance);
  }

  void assertSafetySideEffectsPreserved(Map<String, Object> before, Map<String, Object> after) {
    for (String field :
        List.of(
            "managed_credential_version",
            "managed_synced_version",
            "managed_network_state",
            "managed_retry_at",
            "managed_wait_until",
            "startup_traceparent")) assertEquals(before.get(field), after.get(field), field);
    for (String field :
        List.of(
            "managed_credential",
            "managed_model_credential",
            "token_encrypted",
            "catalog_admitted_spec"))
      assertArrayEquals((byte[]) before.get(field), (byte[]) after.get(field), field);
  }

  void assertProjectionSecrets(
      RecoveryControl control, Map<String, Object> row, InstanceSpec projected) {
    assertArrayEquals(
        managedCrypto.decrypt((byte[]) row.get("token_encrypted"), tenant + "/" + row.get("id")),
        openProjectionSecret(
            control, projected, "instance_token", projected.getSecrets().getInstanceToken()));
    if (projected.getDesired() == DesiredState.DESIRED_STATE_RUNNING) {
      assertArrayEquals(
          "device-current".getBytes(java.nio.charset.StandardCharsets.UTF_8),
          openProjectionSecret(
              control,
              projected,
              "device_credential",
              projected.getSecrets().getDeviceCredential()));
      assertArrayEquals(
          "model-current".getBytes(java.nio.charset.StandardCharsets.UTF_8),
          openProjectionSecret(
              control, projected, "model_credential", projected.getSecrets().getModelCredential()));
    } else {
      assertFalse(projected.getSecrets().hasDeviceCredential());
      assertFalse(projected.getSecrets().hasModelCredential());
    }
  }

  byte[] openProjectionSecret(
      RecoveryControl control, InstanceSpec spec, String name, SealedSecret sealed) {
    try {
      var recipient =
          WorkspaceCrypto.hpke()
              .setupBaseR(
                  sealed.getEnc().toByteArray(),
                  control.sealingKey,
                  ("auriga/sealed/v1/" + spec.getInstanceId() + "/" + name)
                      .getBytes(java.nio.charset.StandardCharsets.UTF_8));
      return recipient.open(
          Long.toString(spec.getGeneration()).getBytes(java.nio.charset.StandardCharsets.UTF_8),
          sealed.getCiphertext().toByteArray());
    } catch (Exception failure) {
      throw new AssertionError(
          "projection secret is not valid for the dispatched generation", failure);
    }
  }

  @Test
  void nodeSessionSendsOnlySafetyProjectionUntilCatalogAdmission() throws Exception {
    var control = new RecoveryControl(tenant);
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              throw new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
            },
            true)) {
      UUID instance =
          TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
      store.in(
          tenant,
          () -> {
            store.lock();
            var row = store.instance(instance);
            service.saveCatalogSpec(row, WorkspaceService.spec(row));
            row = store.instance(instance);
            service.saveSpec(
                row,
                UnifiedSpec.bump(
                    WorkspaceService.spec(row).toBuilder()
                        .putLabels("unreviewed", "pending")
                        .build()));
            return null;
          });
      resources.revoke(
          tenant, instance, unifiedReviewRevocations().toBuilder().setRevision(2).build());
      control.stream.onNext(
          SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
      var safety = control.fake.next().getApply().getSpec();
      assertEquals(instance.toString(), safety.getInstanceId());
      assertFalse(safety.getLabelsMap().containsKey("unreviewed"));
      assertEquals(2, safety.getResourceRevocations(0).getRevision());
      store.in(
          tenant,
          () -> {
            store.lock();
            var row = store.instance(instance);
            assertFalse(service.dispatchable(row));
            assertTrue(WorkspaceService.spec(row).getLabelsMap().containsKey("unreviewed"));
            service.markCatalogChecked(row);
            return null;
          });
      control.stream.onNext(
          SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
      var admitted = control.fake.next().getApply().getSpec();
      assertEquals("pending", admitted.getLabelsOrThrow("unreviewed"));
      assertTrue(admitted.getGeneration() > safety.getGeneration());
    }
  }

  @Test
  void unifiedIncrementalIntentsWaitForGapsAndApplyInOrder() throws Exception {
    var control = new RecoveryControl(tenant);
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    var first = unifiedReviewRef("first", false);
    var second = unifiedReviewRef("second", false);
    var third = unifiedReviewRef("third", false);
    var calls = new ArrayList<Long>();
    var refs =
        Map.of(
            first.getIdentity(), first, second.getIdentity(), second, third.getIdentity(), third);
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              if (!request.getInstanceId().equals(instance.toString()))
                throw new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
              assertEquals(tenant, TenantContext.require());
              calls.add(request.getSelectionRevision());
              var answer =
                  ResolveUnifiedResourcesResponse.newBuilder()
                      .setSelectionRevision(request.getSelectionRevision())
                      .setRevocations(unifiedReviewRevocations());
              request
                  .getSelectionsList()
                  .forEach(selection -> answer.addResources(refs.get(selection.getIdentity())));
              return answer.build();
            })) {
      var one =
          UnifiedSelection.newBuilder()
              .setIdentity(first.getIdentity())
              .setAction("install")
              .build();
      var two = one.toBuilder().setIdentity(second.getIdentity()).build();
      var three = one.toBuilder().setIdentity(third.getIdentity()).build();
      resources.record(tenant, instance, owner, 2, List.of(two));
      resources.reconcile();
      assertEquals(List.of(), calls, "revision 2 must wait for missing revision 1");
      assertEquals(0, resources.snapshot(tenant, instance).spec().getResourceSelectionRevision());
      resources.record(tenant, instance, owner, 1, List.of(one));
      resources.record(tenant, instance, owner, 1, List.of(one));
      resources.reconcile();
      assertEquals(List.of(1L, 2L), calls);
      assertEquals(
          Set.of(first, second),
          new HashSet<>(resources.snapshot(tenant, instance).spec().getUnifiedResourcesList()));
      resources.apply(tenant, instance, owner, 1, List.of(one));
      resources.record(tenant, instance, owner, 3, List.of(three));
      resources.reconcile();
      resources.reconcile();
      assertEquals(List.of(1L, 2L, 3L), calls, "duplicates must not resolve again");
      assertEquals(3, resources.snapshot(tenant, instance).spec().getUnifiedResourcesCount());
      assertThrows(
          AurigaException.class, () -> resources.record(tenant, instance, owner, 2, List.of(one)));
      long applied =
          TenantContext.call(
              tenant,
              () ->
                  store.tx(
                      () ->
                          store.jdbc.queryForObject(
                              "SELECT count(*) FROM unified_resource_intent WHERE tenant_id=? AND instance_id=? AND applied",
                              Long.class,
                              tenant,
                              instance)));
      assertEquals(3, applied);
    }
    assertNotNull(control.node);
  }

  @Test
  void unifiedInboxAcknowledgesLateIntentsAndReconciliationDrainsOldRows() throws Exception {
    policy.maxConcurrentStarts(2);
    new RecoveryControl(tenant);
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    UUID otherOwner = UuidV7.next();
    UUID otherInstance =
        TenantContext.call(tenant, () -> (UUID) service.open(otherOwner).instance().get("id"));
    var present = unifiedReviewRef("present", false);
    var absent = unifiedReviewRef("absent", false);
    var absentChoice =
        UnifiedSelection.newBuilder()
            .setIdentity(absent.getIdentity())
            .setAction("install")
            .build();
    var presentChoice = absentChoice.toBuilder().setIdentity(present.getIdentity()).build();
    var calls = new ArrayList<Long>();
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              boolean first = request.getInstanceId().equals(instance.toString());
              var response =
                  ResolveUnifiedResourcesResponse.newBuilder()
                      .setSelectionRevision(request.getSelectionRevision())
                      .setRevocations(unifiedReviewRevocations());
              if (request.getSynchronizeAssignments()) {
                if (first && request.getSelectionRevision() == 0)
                  response.setSelectionRevision(3).addSelections(presentChoice);
              } else {
                calls.add(request.getSelectionRevision());
                assertEquals(
                    List.of(first ? presentChoice : absentChoice), request.getSelectionsList());
                response.addResources(first ? present : absent);
              }
              return response.build();
            },
            true)) {
      var inbox =
          new InboxProcessor(
              new TenantTransactionManager(store.jdbc.getDataSource()),
              store.jdbc,
              "workspace",
              new EventMetrics(new SimpleMeterRegistry(), "workspace"),
              clock,
              3,
              EventProducers.of(Map.of("resource.*", List.of("resource"))));
      resources.reconcile();
      var committed = resources.snapshot(tenant, instance).spec();
      assertEquals(3, committed.getResourceSelectionRevision());
      assertEquals(List.of(present), committed.getUnifiedResourcesList());

      var late = unifiedDistributionEvent(instance, owner, 1, absentChoice);
      var subject = EventEnvelope.natsSubject(late.type(), "resource");
      assertEquals(
          InboxProcessor.Outcome.PROCESSED,
          inbox.process(
              resources.name(),
              resources,
              subject,
              WorkspaceService.JSON.writeValueAsBytes(late),
              1));
      assertEquals(
          1L,
          store.in(
              tenant,
              () ->
                  store.jdbc.queryForObject(
                      "SELECT count(*) FROM processed_event WHERE tenant_id=? AND event_id=? AND consumer=?",
                      Long.class,
                      tenant,
                      UUID.fromString(late.id()),
                      resources.name())));
      assertEquals(0L, pendingUnifiedIntents(instance));

      var conflicting = unifiedDistributionEvent(instance, owner, 3, absentChoice);
      assertEquals(
          InboxProcessor.Outcome.RETRY,
          inbox.process(
              resources.name(),
              resources,
              subject,
              WorkspaceService.JSON.writeValueAsBytes(conflicting),
              1));
      assertEquals(0L, pendingUnifiedIntents(instance));

      // Reproduce a row persisted by the old behavior after the newer revision had committed.
      store.in(
          tenant,
          () ->
              store.jdbc.update(
                  "INSERT INTO unified_resource_intent(id,tenant_id,instance_id,owner_id,selection_revision,request) VALUES(?,?,?,?,?,?)",
                  UuidV7.next(),
                  tenant,
                  instance,
                  owner,
                  2,
                  UnifiedDistributionInput.newBuilder()
                      .setInstanceId(instance.toString())
                      .addSelections(absentChoice)
                      .build()
                      .toByteArray()));
      assertEquals(1L, pendingUnifiedIntents(instance));
      var next = unifiedDistributionEvent(otherInstance, otherOwner, 1, absentChoice);
      assertEquals(
          InboxProcessor.Outcome.PROCESSED,
          inbox.process(
              resources.name(),
              resources,
              subject,
              WorkspaceService.JSON.writeValueAsBytes(next),
              1));
      resources.reconcile();
      assertEquals(0L, pendingUnifiedIntents(instance));
      assertEquals(0L, pendingUnifiedIntents(otherInstance));
      assertEquals(List.of(3L, 1L), calls);
      var firstSpec = resources.snapshot(tenant, instance).spec();
      assertEquals(3, firstSpec.getResourceSelectionRevision());
      assertEquals(committed.getUnifiedResourcesList(), firstSpec.getUnifiedResourcesList());
      var secondSpec = resources.snapshot(tenant, otherInstance).spec();
      assertEquals(1, secondSpec.getResourceSelectionRevision());
      assertEquals(List.of(absent), secondSpec.getUnifiedResourcesList());
    }
  }

  private long pendingUnifiedIntents(UUID instance) {
    return store.in(
        tenant,
        () ->
            store.jdbc.queryForObject(
                "SELECT count(*) FROM unified_resource_intent WHERE tenant_id=? AND instance_id=? AND NOT applied",
                Long.class,
                tenant,
                instance));
  }

  private EventEnvelope unifiedDistributionEvent(
      UUID instance, UUID account, long revision, UnifiedSelection selection) {
    var data =
        WorkspaceService.JSON
            .createObjectNode()
            .put("instanceId", instance.toString())
            .put("ownerId", account.toString())
            .put("selectionRevision", revision);
    var identity = selection.getIdentity();
    data.putArray("selections")
        .addObject()
        .put("action", selection.getAction())
        .putObject("identity")
        .put("tenantId", identity.getTenantId())
        .put("packageId", identity.getPackageId())
        .put("versionId", identity.getVersionId())
        .put("kind", identity.getKind())
        .put("version", identity.getVersion())
        .put("manifestDigest", identity.getManifestDigest());
    return new EventEnvelope(
        "1.0",
        UuidV7.next().toString(),
        "auriga/resource",
        "resource.catalog_distribution_requested",
        clock.instant().toString(),
        instance.toString(),
        "application/json",
        "1",
        tenant.toString(),
        null,
        data);
  }

  @Test
  void unifiedRenewalPreservesRemovedAndRenewsHealthyEntriesIndependently() throws Exception {
    new RecoveryControl(tenant);
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    var removed = unifiedReviewRef("removed", true);
    var healthy = unifiedReviewRef("healthy", false);
    var unavailable = unifiedReviewRef("unavailable", false);
    seedUnifiedReview(instance, 1, List.of(removed, healthy, unavailable));
    var renewed =
        healthy.toBuilder()
            .setLease(
                healthy.getLease().toBuilder()
                    .setExpiresAt(clock.instant().plusSeconds(10800).toString()))
            .build();
    var calls = new java.util.concurrent.atomic.AtomicInteger();
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              if (!request.getInstanceId().equals(instance.toString()))
                throw new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
              calls.incrementAndGet();
              assertEquals(tenant, TenantContext.require());
              var actions = new HashMap<String, String>();
              request
                  .getSelectionsList()
                  .forEach(s -> actions.put(s.getIdentity().getPackageId(), s.getAction()));
              assertEquals("remove", actions.get(removed.getIdentity().getPackageId()));
              assertEquals("enable", actions.get(healthy.getIdentity().getPackageId()));
              assertEquals("install", actions.get(unavailable.getIdentity().getPackageId()));
              return ResolveUnifiedResourcesResponse.newBuilder()
                  .setSelectionRevision(1)
                  .addResources(renewed)
                  .setRevocations(unifiedReviewRevocations())
                  .build();
            })) {
      resources.record(
          tenant,
          instance,
          owner,
          1,
          List.of(
              UnifiedSelection.newBuilder()
                  .setIdentity(removed.getIdentity())
                  .setAction("remove")
                  .build(),
              UnifiedSelection.newBuilder()
                  .setIdentity(healthy.getIdentity())
                  .setAction("enable")
                  .build(),
              UnifiedSelection.newBuilder()
                  .setIdentity(unavailable.getIdentity())
                  .setAction("install")
                  .build()));
      requestUnifiedRefresh(instance);
      clock.now = clock.now.plusSeconds(2000);
      resources.reconcile();
      assertEquals(1, calls.get());
      var view = resources.snapshot(tenant, instance);
      var actual = new HashMap<String, UnifiedResourceRef>();
      view.spec()
          .getUnifiedResourcesList()
          .forEach(r -> actual.put(r.getIdentity().getPackageId(), r));
      assertEquals(
          removed,
          actual.get(removed.getIdentity().getPackageId()),
          "unconfirmed tombstone must remain byte-for-byte REMOVED");
      assertEquals(renewed, actual.get(healthy.getIdentity().getPackageId()));
      assertEquals(
          unavailable,
          actual.get(unavailable.getIdentity().getPackageId()),
          "failed entry keeps its old signed expiry");
      assertEquals(DesiredState.DESIRED_STATE_RUNNING, view.spec().getDesired());
    }
  }

  @Test
  void unifiedRenewalSkipsMissingOriginalIntentAndContinuesOtherInstances() throws Exception {
    policy.maxConcurrentStarts(2);
    new RecoveryControl(tenant);
    UUID missing =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    var missingRef = unifiedReviewRef("missing-original", false);
    seedUnifiedReview(missing, 1, List.of(missingRef));
    UUID otherOwner = UuidV7.next();
    UUID healthy =
        TenantContext.call(tenant, () -> (UUID) service.open(otherOwner).instance().get("id"));
    var healthyRef = unifiedReviewRef("healthy-original", false);
    seedUnifiedReview(healthy, 1, List.of(healthyRef));
    var renewed =
        healthyRef.toBuilder()
            .setLease(
                healthyRef.getLease().toBuilder()
                    .setExpiresAt(clock.instant().plusSeconds(10800).toString()))
            .build();
    var calls = new java.util.concurrent.atomic.AtomicInteger();
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              assertNotEquals(
                  missing.toString(),
                  request.getInstanceId(),
                  "missing original must never reach the resolver");
              if (!request.getInstanceId().equals(healthy.toString()))
                throw new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
              calls.incrementAndGet();
              assertEquals("install", request.getSelections(0).getAction());
              return ResolveUnifiedResourcesResponse.newBuilder()
                  .setSelectionRevision(1)
                  .addResources(renewed)
                  .setRevocations(unifiedReviewRevocations())
                  .build();
            })) {
      resources.record(
          tenant,
          healthy,
          otherOwner,
          1,
          List.of(
              UnifiedSelection.newBuilder()
                  .setIdentity(healthyRef.getIdentity())
                  .setAction("install")
                  .build()));
      var before = resources.snapshot(tenant, missing).spec();
      requestUnifiedRefresh(missing);
      requestUnifiedRefresh(healthy);
      clock.now = clock.now.plusSeconds(2000);
      resources.reconcile();
      assertEquals(1, calls.get());
      assertEquals(before, resources.snapshot(tenant, missing).spec());
      assertEquals(
          List.of(renewed), resources.snapshot(tenant, healthy).spec().getUnifiedResourcesList());
    }
  }

  @Test
  void unifiedRenewalReplaysRecordedIntentAndAcceptsAuthoritySafetyDisable() throws Exception {
    new RecoveryControl(tenant);
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    var removed = unifiedReviewRef("removed", true);
    var healthy = unifiedReviewRef("healthy", false);
    var withdrawn = unifiedReviewRef("withdrawn", false);
    seedUnifiedReview(instance, 3, List.of(removed, healthy, withdrawn));
    var original =
        UnifiedSelection.newBuilder()
            .setIdentity(healthy.getIdentity())
            .setAction("install")
            .build();
    var renewed =
        healthy.toBuilder()
            .setLease(
                healthy.getLease().toBuilder()
                    .setExpiresAt(clock.instant().plusSeconds(10800).toString()))
            .build();
    var disabled =
        withdrawn.toBuilder()
            .setInstallationRevision(2)
            .setEnabled(false)
            .setDesiredState(UnifiedResourceDesiredState.UNIFIED_RESOURCE_DESIRED_STATE_DISABLED)
            .build();
    var calls = new java.util.concurrent.atomic.AtomicInteger();
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              if (!request.getInstanceId().equals(instance.toString()))
                throw new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
              calls.incrementAndGet();
              assertEquals(
                  List.of(original),
                  request.getSelectionsList(),
                  "resolver requires immutable original distribution actions");
              return ResolveUnifiedResourcesResponse.newBuilder()
                  .setSelectionRevision(3)
                  .addAllResources(List.of(removed, renewed, disabled))
                  .setRevocations(unifiedReviewRevocations())
                  .build();
            })) {
      resources.record(tenant, instance, owner, 3, List.of(original));
      requestUnifiedRefresh(instance);
      clock.now = clock.now.plusSeconds(2000);
      resources.reconcile();
      assertEquals(1, calls.get());
      var view = resources.snapshot(tenant, instance);
      assertEquals(List.of(removed, renewed, disabled), view.spec().getUnifiedResourcesList());
      assertEquals(DesiredState.DESIRED_STATE_RUNNING, view.spec().getDesired());
    }
  }

  void requestUnifiedRefresh(UUID instance) {
    store.in(
        tenant,
        () ->
            store.jdbc.update(
                "UPDATE instance SET unified_refresh_pending=true WHERE tenant_id=? AND id=?",
                tenant,
                instance));
  }

  UnifiedResourceRef unifiedReviewRef(String name, boolean removed) {
    return UnifiedResourceRef.newBuilder()
        .setIdentity(
            UnifiedResourceIdentity.newBuilder()
                .setTenantId(tenant.toString())
                .setPackageId(UuidV7.next().toString())
                .setVersionId(UuidV7.next().toString())
                .setKind("skill")
                .setVersion("1.0.0")
                .setManifestDigest("sha256:" + "a".repeat(64)))
        .setInstallationRevision(removed ? 2 : 1)
        .setReleaseSequence(1)
        .setEnabled(!removed)
        .setDesiredState(
            removed
                ? UnifiedResourceDesiredState.UNIFIED_RESOURCE_DESIRED_STATE_REMOVED
                : UnifiedResourceDesiredState.UNIFIED_RESOURCE_DESIRED_STATE_ENABLED)
        .setEnvelope(
            UnifiedEnvelope.newBuilder().setStatement(UnifiedStatement.newBuilder().setName(name)))
        .setLease(
            UnifiedLease.newBuilder().setExpiresAt(clock.instant().plusSeconds(3600).toString()))
        .build();
  }

  ResourceRevocationList unifiedReviewRevocations() {
    return ResourceRevocationList.newBuilder()
        .setTenantId(tenant.toString())
        .setRevision(1)
        .build();
  }

  void seedUnifiedReview(UUID instance, long revision, List<UnifiedResourceRef> refs) {
    TenantContext.run(
        tenant,
        () ->
            store.tx(
                () -> {
                  var row = store.instance(instance);
                  service.saveSpec(
                      row,
                      WorkspaceService.spec(row).toBuilder()
                          .setResourceSelectionRevision(revision)
                          .addAllUnifiedResources(refs)
                          .setGeneration(((Number) row.get("generation")).longValue() + 1)
                          .build());
                  return null;
                }));
  }

  @Test
  void unifiedIntentsLockExactBytesAndRejectStaleReports() throws Exception {
    var control = new RecoveryControl(tenant);
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    var id =
        auriga.contracts.resource.v1.UnifiedResourceIdentity.newBuilder()
            .setTenantId(tenant.toString())
            .setPackageId(UuidV7.next().toString())
            .setVersionId(UuidV7.next().toString())
            .setKind("skill")
            .setVersion("1.0.0")
            .setManifestDigest("sha256:" + "a".repeat(64))
            .build();
    var ref =
        auriga.contracts.resource.v1.UnifiedResourceRef.newBuilder()
            .setInstallationRevision(1)
            .setDesiredState(
                auriga.contracts.resource.v1.UnifiedResourceDesiredState
                    .UNIFIED_RESOURCE_DESIRED_STATE_ENABLED)
            .setIdentity(id)
            .setEnabled(true)
            .setReleaseSequence(1)
            .setEnvelope(
                auriga.contracts.resource.v1.UnifiedEnvelope.newBuilder()
                    .setSignature(
                        auriga.contracts.resource.v1.ResourceSignature.newBuilder()
                            .setKid("test")
                            .setValue("first")))
            .setLease(
                auriga.contracts.resource.v1.UnifiedLease.newBuilder()
                    .setExpiresAt(clock.instant().plusSeconds(3600).toString()))
            .build();
    var list =
        auriga.contracts.resource.v1.ResourceRevocationList.newBuilder()
            .setTenantId(tenant.toString())
            .setRevision(1)
            .build();
    var choice =
        auriga.contracts.resource.v1.UnifiedSelection.newBuilder()
            .setIdentity(id)
            .setAction("install")
            .build();
    var answer =
        new java.util.concurrent.atomic.AtomicReference<>(
            auriga.contracts.resource.v1.ResolveUnifiedResourcesResponse.newBuilder()
                .setSelectionRevision(1)
                .addResources(ref)
                .setRevocations(list)
                .build());
    var calls = new java.util.concurrent.atomic.AtomicInteger();
    try (var resources =
        new WorkspaceUnifiedResources(
            service,
            inputs,
            request -> {
              assertFalse(
                  org.springframework.transaction.support.TransactionSynchronizationManager
                      .isActualTransactionActive());
              calls.incrementAndGet();
              return answer.get();
            })) {
      var eventData =
          WorkspaceService.JSON.valueToTree(
              Map.of(
                  "instanceId",
                  instance.toString(),
                  "ownerId",
                  owner.toString(),
                  "selectionRevision",
                  1,
                  "selections",
                  List.of(
                      Map.of(
                          "action",
                          "install",
                          "identity",
                          Map.of(
                              "tenantId",
                              id.getTenantId(),
                              "packageId",
                              id.getPackageId(),
                              "versionId",
                              id.getVersionId(),
                              "kind",
                              "skill",
                              "version",
                              id.getVersion(),
                              "manifestDigest",
                              id.getManifestDigest())))));
      var event =
          new ReceivedEvent(
              UuidV7.next(),
              "resource.catalog_distribution_requested",
              "auriga/resource",
              instance.toString(),
              clock.instant(),
              tenant,
              "1",
              null,
              eventData);
      resources.handle(event);
      resources.handle(event);
      assertThrows(
          AurigaException.class,
          () ->
              resources.handle(
                  new ReceivedEvent(
                      UuidV7.next(),
                      event.type(),
                      "auriga/org",
                      event.subject(),
                      event.time(),
                      event.tenantId(),
                      event.dataVersion(),
                      null,
                      eventData)));
      var installed = resources.apply(tenant, instance, owner, 1, List.of(choice));
      assertEquals(control.node, installed.node());
      assertEquals(ref, installed.spec().getUnifiedResources(0));
      assertEquals(
          installed.spec(), resources.apply(tenant, instance, owner, 1, List.of(choice)).spec());
      assertEquals(1, calls.get(), "same revision must not resolve again");
      assertThrows(
          AurigaException.class,
          () ->
              resources.apply(
                  tenant,
                  instance,
                  owner,
                  1,
                  List.of(choice.toBuilder().setAction("disable").build())));
      assertThrows(AurigaException.class, () -> resources.snapshot(UuidV7.next(), instance));
      var stale =
          auriga.contracts.resource.v1.UnifiedInstallationReport.newBuilder()
              .setClientId(instance.toString())
              .setIdentity(id)
              .setInstallationRevision(99)
              .setGeneration(installed.spec().getGeneration())
              .setObservedGeneration(installed.spec().getGeneration())
              .setSelectionRevision(1)
              .setState("applied")
              .build();
      TenantContext.run(
          tenant,
          () ->
              store.tx(
                  () ->
                      store.jdbc.update(
                          "UPDATE instance SET status=? WHERE tenant_id=? AND id=?",
                          InstanceStatus.newBuilder()
                              .setObservedGeneration(installed.spec().getGeneration())
                              .addUnifiedResourceReports(stale)
                              .build()
                              .toByteArray(),
                          tenant,
                          instance)));
      assertTrue(resources.snapshot(tenant, instance).reports().isEmpty());
      var fresh =
          stale.toBuilder()
              .setInstallationRevision(1)
              .setReportSource("member")
              .setState("failed")
              .build();
      TenantContext.run(
          tenant,
          () ->
              store.tx(
                  () ->
                      store.jdbc.update(
                          "UPDATE instance SET status=? WHERE tenant_id=? AND id=?",
                          InstanceStatus.newBuilder()
                              .setObservedGeneration(installed.spec().getGeneration())
                              .addUnifiedResourceReports(fresh)
                              .build()
                              .toByteArray(),
                          tenant,
                          instance)));
      assertEquals(
          "node", resources.snapshot(tenant, instance).reports().getFirst().getReportSource());
      var revoked =
          list.toBuilder()
              .setRevision(2)
              .addRevokedArtifacts(
                  auriga.contracts.resource.v1.RevokedArtifact.newBuilder()
                      .setPackageId(id.getPackageId())
                      .setVersionId(id.getVersionId())
                      .setDigest("sha256:" + "b".repeat(64)))
              .build();
      resources.revoke(tenant, instance, revoked);
      var stopped = resources.snapshot(tenant, instance);
      assertEquals(DesiredState.DESIRED_STATE_RUNNING, stopped.spec().getDesired());
      assertEquals(
          ref,
          stopped.spec().getUnifiedResources(0),
          "revocation cannot change resource-assigned intent/CAS");
      resources.revoke(tenant, instance, revoked);
      assertEquals(
          stopped.spec().getGeneration(),
          resources.snapshot(tenant, instance).spec().getGeneration());
      var tombstone =
          stopped.spec().getUnifiedResources(0).toBuilder()
              .setInstallationRevision(2)
              .setDesiredState(
                  auriga.contracts.resource.v1.UnifiedResourceDesiredState
                      .UNIFIED_RESOURCE_DESIRED_STATE_REMOVED)
              .setEnvelope(
                  ref.getEnvelope().toBuilder()
                      .setSignature(
                          ref.getEnvelope().getSignature().toBuilder().setValue("removed")))
              .setEnabled(false)
              .build();
      var removedResolution =
          auriga.contracts.resource.v1.ResolveUnifiedResourcesResponse.newBuilder()
              .setSelectionRevision(2)
              .addResources(tombstone)
              .setRevocations(revoked)
              .build();
      try (var removals =
          new WorkspaceUnifiedResources(service, inputs, request -> removedResolution)) {
        var removing =
            removals.apply(
                tenant,
                instance,
                owner,
                2,
                List.of(choice.toBuilder().setAction("remove").build()));
        var collectedResolution = removedResolution.toBuilder().clearResources().build();
        assertEquals(
            removing.spec(),
            removals.refresh(tenant, instance, owner, 2, collectedResolution).spec(),
            "unacknowledged tombstone must remain");
        var removedReport =
            fresh.toBuilder()
                .setInstallationRevision(1)
                .setGeneration(removing.spec().getGeneration())
                .setObservedGeneration(removing.spec().getGeneration())
                .setSelectionRevision(2)
                .setState("removed")
                .build();
        for (long installationRevision : List.of(1L, 2L)) {
          var report =
              removedReport.toBuilder().setInstallationRevision(installationRevision).build();
          TenantContext.run(
              tenant,
              () ->
                  store.tx(
                      () ->
                          store.jdbc.update(
                              "UPDATE instance SET status=? WHERE tenant_id=? AND id=?",
                              InstanceStatus.newBuilder()
                                  .setObservedGeneration(removing.spec().getGeneration())
                                  .addUnifiedResourceReports(report)
                                  .build()
                                  .toByteArray(),
                              tenant,
                              instance)));
          if (installationRevision == 1) {
            assertEquals(
                removing.spec(),
                removals.refresh(tenant, instance, owner, 2, collectedResolution).spec(),
                "stale installation CAS cannot collect tombstone");
          } else {
            var collected = removals.refresh(tenant, instance, owner, 2, collectedResolution);
            assertEquals(0, collected.spec().getUnifiedResourcesCount());
            assertEquals(removing.spec().getGeneration() + 1, collected.spec().getGeneration());
          }
        }
      }
      memberStatus = MemberStatus.MEMBER_STATUS_DISABLED;
      assertThrows(
          AurigaException.class,
          () -> resources.record(tenant, instance, owner, 2, List.of(choice)));
    }
  }

  @Test
  void startupTraceSurvivesConcurrentOpenDispatchReconnectAndMaterialGeneration() throws Exception {
    policy.maxConcurrentStarts(10);
    var control = new RecoveryControl(tenant);
    String first = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    String second = "00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01";
    UUID other = UuidV7.next();
    UUID id;
    UUID otherId;
    try (var executor = Executors.newFixedThreadPool(2)) {
      var a =
          executor.submit(
              () ->
                  auriga.common.context.RequestContext.start("startup-a", first)
                      .call(
                          () ->
                              TenantContext.call(
                                  tenant, () -> (UUID) service.open(owner).instance().get("id"))));
      var b =
          executor.submit(
              () ->
                  auriga.common.context.RequestContext.start("startup-b", second)
                      .call(
                          () ->
                              TenantContext.call(
                                  tenant, () -> (UUID) service.open(other).instance().get("id"))));
      id = a.get(10, TimeUnit.SECONDS);
      otherId = b.get(10, TimeUnit.SECONDS);
    }
    assertTrue(auriga.common.context.RequestContext.current().isEmpty());
    // Open has completed before Inventory allows the independent dispatch worker to send.
    control.stream.onNext(
        SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
    Map<String, ApplySpec> deliveries = new HashMap<>();
    for (int i = 0; i < 2; i++) {
      var delivery = control.fake.next().getApply();
      deliveries.put(delivery.getSpec().getInstanceId(), delivery);
    }
    assertEquals(
        first.substring(3, 35), deliveries.get(id.toString()).getTraceparent().substring(3, 35));
    assertEquals(
        second.substring(3, 35),
        deliveries.get(otherId.toString()).getTraceparent().substring(3, 35));
    assertNotEquals(
        first.substring(36, 52), deliveries.get(id.toString()).getTraceparent().substring(36, 52));
    var devices = org.mockito.Mockito.mock(auriga.iam.api.ManagedDeviceCredentials.class);
    org.mockito.Mockito.when(devices.issue(org.mockito.ArgumentMatchers.any()))
        .thenAnswer(
            call -> {
              assertEquals(
                  first.substring(3, 35),
                  auriga.common.context.RequestContext.current().orElseThrow().trace().traceId());
              return auriga.contracts.iam.v1.IssueManagedDeviceResponse.newBuilder()
                  .setDeviceId(UuidV7.next().toString())
                  .setCredential("a".repeat(43))
                  .setExpiresAt(NodeEnrollment.timestamp(clock.instant().plusSeconds(3600)))
                  .build();
            });
    var network =
        new WorkspaceManagedNetwork(
            service, managedCrypto, devices, WorkspaceService.JSON.createObjectNode());
    TenantContext.run(tenant, () -> network.reconcile(store.tx(() -> store.instance(id))));
    control.reconnect();
    control.stream.onNext(
        SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
    deliveries.clear();
    for (int i = 0; i < 2; i++) {
      var delivery = control.fake.next().getApply();
      deliveries.put(delivery.getSpec().getInstanceId(), delivery);
    }
    var derived = deliveries.get(id.toString());
    assertTrue(derived.getSpec().getGeneration() > 1);
    assertEquals(first.substring(3, 35), derived.getTraceparent().substring(3, 35));
    TenantContext.run(
        tenant,
        () -> {
          clock.now = clock.now.plusSeconds(1);
          service.status(
              control.node,
              InstanceStatus.newBuilder()
                  .setInstanceId(id.toString())
                  .setObservedGeneration(derived.getSpec().getGeneration())
                  .setPhase(InstancePhase.INSTANCE_PHASE_STOPPED)
                  .setUpdatedAt(NodeEnrollment.timestamp(clock.instant()))
                  .build());
          assertFalse(
              WorkspaceStartupTrace.parent(store.tx(() -> store.instance(id))).isEmpty(),
              "restart checkpoint must retain cause");
          clock.now = clock.now.plusSeconds(1);
          service.status(
              control.node,
              InstanceStatus.newBuilder()
                  .setInstanceId(id.toString())
                  .setObservedGeneration(derived.getSpec().getGeneration())
                  .setReady(true)
                  .setPhase(InstancePhase.INSTANCE_PHASE_RUNNING)
                  .setUpdatedAt(NodeEnrollment.timestamp(clock.instant()))
                  .build());
          assertEquals("", WorkspaceStartupTrace.parent(store.tx(() -> store.instance(id))));
          auriga.common.context.RequestContext.start("no-change-open", second)
              .run(() -> service.open(owner));
          var row = store.tx(() -> store.instance(id));
          assertEquals("", WorkspaceStartupTrace.parent(row));
          assertEquals(
              derived.getSpec().getGeneration(), WorkspaceService.spec(row).getGeneration());
          assertEquals(
              WorkspaceService.spec(row),
              WorkspaceStartupTrace.dispatch(row, WorkspaceService.spec(row)).getSpec());
        });
    control.reconnect();
    control.stream.onNext(
        SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
    for (int i = 0; i < 2; i++) {
      var delivery = control.fake.next().getApply();
      if (delivery.getSpec().getInstanceId().equals(id.toString()))
        assertTrue(delivery.getTraceparent().isEmpty());
    }
  }

  @Test
  void managedCredentialLifecycleIsFencedAndMaterialIsSealed() throws Exception {
    service.requireManagedNetworkCredentials();
    var join = joinRequest(token().token(), TestPki.key());
    var joined = enrollment.join(join);
    UUID node = UUID.fromString(joined.getNodeId());
    var fake = new FakeNode();
    var context =
        Context.current()
            .withValue(NodeSessions.PEER, NodeCa.parse(joined.getCertificateChain().toByteArray()));
    var stream = context.call(() -> sessions.session(fake));
    stream.onNext(
        SessionRequest.newBuilder()
            .setHello(
                Hello.newBuilder()
                    .setNodeId(node.toString())
                    .setProtocolVersion(1)
                    .setOs("linux")
                    .setArch("amd64")
                    .setIngressEndpoint("https://node.example.com:7443")
                    .addDrivers(RuntimeKind.RUNTIME_KIND_DOCKER)
                    .setCapacity(
                        Capacity.newBuilder().setCpuMillis(10000).setMemoryMb(8192).setDiskGb(100))
                    .setSealingKeyId(
                        HexFormat.of()
                            .formatHex(
                                WorkspaceCrypto.hash(join.getSealingPublicKey().toByteArray()))
                            .substring(0, 16)))
            .build());
    assertTrue(fake.next().hasWelcome());
    stream.onNext(SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
    var devices = org.mockito.Mockito.mock(auriga.iam.api.ManagedDeviceCredentials.class);
    var attempts = new java.util.concurrent.atomic.AtomicInteger();
    org.mockito.Mockito.when(devices.issue(org.mockito.ArgumentMatchers.any()))
        .thenAnswer(
            invocation -> {
              assertFalse(
                  org.springframework.transaction.support.TransactionSynchronizationManager
                      .isActualTransactionActive());
              auriga.contracts.iam.v1.IssueManagedDeviceRequest request = invocation.getArgument(0);
              assertEquals(owner.toString(), request.getOwnerId());
              if (attempts.getAndIncrement() == 0)
                throw new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE);
              return auriga.contracts.iam.v1.IssueManagedDeviceResponse.newBuilder()
                  .setDeviceId(UuidV7.next().toString())
                  .setCredential("a".repeat(43))
                  .setExpiresAt(NodeEnrollment.timestamp(clock.instant().plusSeconds(3600)))
                  .build();
            });
    var network =
        new WorkspaceManagedNetwork(
            service, managedCrypto, devices, WorkspaceService.JSON.createObjectNode());
    var bindings = new WorkspaceManagedBindings(store, inputs);
    TenantContext.run(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          assertFalse(service.dispatchable(store.tx(() -> store.instance(id))));
          sessions.dispatch();
          assertTrue(fake.responses.isEmpty(), "no initial spec before the credential is sealed");
          store.tx(
              () ->
                  store.jdbc.update(
                      "UPDATE instance SET node_id=?,managed_retry_at=?,managed_wait_until=? WHERE tenant_id=? AND id=?",
                      node,
                      WorkspaceStore.time(clock.instant()),
                      WorkspaceStore.time(clock.instant().plusSeconds(30)),
                      tenant,
                      id));
          var request =
              auriga.contracts.workspace.v1.GetManagedInstanceBindingRequest.newBuilder()
                  .setTenantId(tenant.toString())
                  .setInstanceId(id.toString())
                  .build();
          assertTrue(bindings.get(request).getActive());
          network.tickTenant();
          assertNull(store.tx(() -> store.instance(id)).get("managed_credential"));
          network.tickTenant();
          assertEquals(1, attempts.get());
          clock.now = clock.now.plusSeconds(31);
          network.tickTenant();
          var row = store.tx(() -> store.instance(id));
          assertNotNull(row.get("managed_credential"));
          assertTrue(WorkspaceService.spec(row).getSecrets().hasDeviceCredential());
          assertTrue(service.dispatchable(row));
          sessions.dispatch();
          assertTrue(
              assertDoesNotThrow(fake::next)
                  .getApply()
                  .getSpec()
                  .getSecrets()
                  .hasDeviceCredential());
          var refreshFrame = assertDoesNotThrow(fake::next);
          assertTrue(refreshFrame.hasCommand());
          assertEquals("managed_network_ready", refreshFrame.getCommand().getRestart().getReason());
          stream.onNext(
              SessionRequest.newBuilder()
                  .setResult(
                      CommandResult.newBuilder()
                          .setCommandId(refreshFrame.getCommand().getCommandId())
                          .setInstanceId(id.toString())
                          .setOk(true))
                  .build());
          assertFalse(
              new String(
                      WorkspaceService.spec(row).toByteArray(),
                      java.nio.charset.StandardCharsets.ISO_8859_1)
                  .contains("a".repeat(43)));
          long before = bindings.get(request).getCredentialVersion();
          service.operate(id, actor(), "restart");
          assertTrue(bindings.get(request).getCredentialVersion() > before);
          assertNull(store.tx(() -> store.instance(id)).get("managed_credential"));
          assertFalse(service.dispatchable(store.tx(() -> store.instance(id))));
          var delivery = new NodeDeliveries(store, clock, service::dispatchable);
          assertTrue(
              store.tx(() -> delivery.claim(node, UuidV7.next(), Set.of())).isEmpty(),
              "restart cannot run with the previous credential");
          network.reconcile(store.tx(() -> store.instance(id)));
          assertEquals(1, store.tx(() -> delivery.claim(node, UuidV7.next(), Set.of())).size());
          service.operate(id, actor(), "stop");
          assertTrue(service.dispatchable(store.tx(() -> store.instance(id))));
          assertFalse(bindings.get(request).getActive());
          assertFalse(
              WorkspaceService.spec(store.tx(() -> store.instance(id)))
                  .getSecrets()
                  .hasDeviceCredential());
          network.reconcile(store.tx(() -> store.instance(id)));
          org.mockito.Mockito.verify(devices)
              .revoke(
                  org.mockito.ArgumentMatchers.argThat(
                      r -> r.getInstanceId().equals(id.toString())));
          memberStatus = MemberStatus.MEMBER_STATUS_OFFBOARDED;
          assertFalse(bindings.get(request).getActive());
          memberStatus = MemberStatus.MEMBER_STATUS_ACTIVE;
          service.operate(id, actor(), "start");
          network.reconcile(store.tx(() -> store.instance(id)));
          new WorkspaceAdmin(service, inputs).delete(id, false, owner);
          assertFalse(bindings.get(request).getActive());
          network.reconcile(
              store.tx(
                  () ->
                      store.one("SELECT * FROM instance WHERE tenant_id=? AND id=?", tenant, id)));
          assertNull(
              store
                  .tx(
                      () ->
                          store.one(
                              "SELECT * FROM instance WHERE tenant_id=? AND id=?", tenant, id))
                  .get("managed_credential"));
          assertEquals(
              "common.forbidden",
              assertThrows(
                      AurigaException.class,
                      () ->
                          bindings.get(
                              request.toBuilder().setTenantId(UuidV7.next().toString()).build()))
                  .errorCode()
                  .code());
        });
  }

  UUID managedFixture() throws Exception {
    service.requireManagedNetworkCredentials();
    UUID node =
        UUID.fromString(enrollment.join(joinRequest(token().token(), TestPki.key())).getNodeId());
    return TenantContext.call(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          store.tx(
              () ->
                  store.jdbc.update(
                      "UPDATE instance SET node_id=?,managed_retry_at=?,managed_wait_until=? WHERE tenant_id=? AND id=?",
                      node,
                      WorkspaceStore.time(clock.instant()),
                      WorkspaceStore.time(clock.instant().plusSeconds(30)),
                      tenant,
                      id));
          return id;
        });
  }

  auriga.contracts.iam.v1.IssueManagedDeviceResponse managedResponse() {
    return auriga.contracts.iam.v1.IssueManagedDeviceResponse.newBuilder()
        .setDeviceId(UuidV7.next().toString())
        .setCredential("a".repeat(43))
        .setExpiresAt(NodeEnrollment.timestamp(clock.instant().plusSeconds(3600)))
        .build();
  }

  @Test
  void managedModelsDiscoverAllowedPoolSealSeparatelyAndRemoveOnPermissionLoss() throws Exception {
    UUID id = managedFixture();
    String credential = "amc." + UUID.randomUUID();
    var response = managedResponse().toBuilder().setModelCredential(credential).build();
    var server =
        com.sun.net.httpserver.HttpServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0);
    var calls = new java.util.concurrent.atomic.AtomicInteger();
    var observedTrace = new java.util.concurrent.atomic.AtomicReference<String>();
    server.createContext(
        "/ai/v1/models",
        exchange -> {
          assertEquals(
              "Bearer " + credential, exchange.getRequestHeaders().getFirst("Authorization"));
          calls.incrementAndGet();
          observedTrace.set(exchange.getRequestHeaders().getFirst("traceparent"));
          byte[] body =
              "{\"data\":[{\"id\":\"pool-a\"},{\"id\":\"pool-b\"}]}"
                  .getBytes(java.nio.charset.StandardCharsets.UTF_8);
          exchange.sendResponseHeaders(200, body.length);
          try (var out = exchange.getResponseBody()) {
            out.write(body);
          }
          exchange.close();
        });
    server.start();
    try {
      var installation =
          WorkspaceService.JSON
              .createObjectNode()
              .put("modelBaseUrl", "http://127.0.0.1:" + server.getAddress().getPort() + "/ai/v1");
      var models = new WorkspaceManagedModels(service, managedCrypto, installation);
      TenantContext.run(
          tenant,
          () -> {
            var row = store.tx(() -> store.instance(id));
            var initial = row;
            String parent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
            auriga.common.context.RequestContext.start("model-catalogue", parent)
                .run(() -> models.reconcile(initial, response));
            var trace = auriga.common.context.TraceContext.parse(observedTrace.get()).orElseThrow();
            assertEquals(parent.substring(3, 35), trace.traceId());
            assertNotEquals(parent.substring(36, 52), trace.spanId());
            row = store.tx(() -> store.instance(id));
            assertNotNull(row.get("managed_model_credential"));
            assertTrue(WorkspaceService.spec(row).getSecrets().hasModelCredential());
            assertFalse(WorkspaceService.spec(row).getSecrets().hasDeviceCredential());
            models.reconcile(row, response);
            assertEquals(1, calls.get());
            models.reconcile(row, response.toBuilder().clearModelCredential().build());
            row = store.tx(() -> store.instance(id));
            assertNull(row.get("managed_model_credential"));
            assertFalse(WorkspaceService.spec(row).getSecrets().hasModelCredential());
            // A delayed pool lookup from the prior lifecycle must not install an old key.
            service.operate(id, actor(), "restart");
            models.reconcile(row, response);
            row = store.tx(() -> store.instance(id));
            assertNull(row.get("managed_model_credential"));
            assertFalse(WorkspaceService.spec(row).getSecrets().hasModelCredential());
          });
    } finally {
      server.stop(0);
    }
  }

  @Test
  void managedModelMaterialsAreClearedOnStopAndDelete() throws Exception {
    for (String action : List.of("stop", "delete")) {
      UUID id = managedFixture();
      TenantContext.run(
          tenant,
          () -> {
            store.tx(
                () -> {
                  byte[] encrypted =
                      managedCrypto.encrypt(
                          "{}".getBytes(java.nio.charset.StandardCharsets.UTF_8),
                          tenant + "/managed-model/" + id);
                  store.jdbc.update(
                      "UPDATE instance SET managed_model_credential=? WHERE tenant_id=? AND id=?",
                      encrypted,
                      tenant,
                      id);
                  var row = store.instance(id);
                  var spec = WorkspaceService.spec(row);
                  service.saveSpec(
                      row, spec.toBuilder().setGeneration(spec.getGeneration() + 1).build());
                  assertTrue(
                      WorkspaceService.spec(store.instance(id)).getSecrets().hasModelCredential());
                  return null;
                });
            if (action.equals("stop")) service.operate(id, actor(), "stop");
            else new WorkspaceAdmin(service, inputs).delete(id, false, owner);
            var stopped =
                store.tx(
                    () ->
                        store.one("SELECT * FROM instance WHERE tenant_id=? AND id=?", tenant, id));
            assertNull(stopped.get("managed_model_credential"), action);
            assertFalse(WorkspaceService.spec(stopped).getSecrets().hasModelCredential(), action);
          });
    }
  }

  @Test
  void managedModelMaterialsAreClearedWhenInstallationBecomesInvalid() throws Exception {
    UUID id = managedFixture();
    var models =
        new WorkspaceManagedModels(
            service,
            managedCrypto,
            WorkspaceService.JSON.createObjectNode().put("modelBaseUrl", "file:///ai/v1"));
    TenantContext.run(
        tenant,
        () -> {
          store.tx(
              () -> {
                byte[] encrypted =
                    managedCrypto.encrypt(
                        "{}".getBytes(java.nio.charset.StandardCharsets.UTF_8),
                        tenant + "/managed-model/" + id);
                store.jdbc.update(
                    "UPDATE instance SET managed_model_credential=? WHERE tenant_id=? AND id=?",
                    encrypted,
                    tenant,
                    id);
                var row = store.instance(id);
                var spec = WorkspaceService.spec(row);
                service.saveSpec(
                    row, spec.toBuilder().setGeneration(spec.getGeneration() + 1).build());
                return null;
              });
          var before = store.tx(() -> store.instance(id));
          assertTrue(WorkspaceService.spec(before).getSecrets().hasModelCredential());
          var response = managedResponse().toBuilder().setModelCredential("unusable").build();
          models.reconcile(before, response);
          var cleared = store.tx(() -> store.instance(id));
          assertNull(cleared.get("managed_model_credential"));
          assertFalse(WorkspaceService.spec(cleared).getSecrets().hasModelCredential());
          assertTrue(
              WorkspaceService.spec(cleared).getGeneration()
                  > WorkspaceService.spec(before).getGeneration());
          models.reconcile(cleared, response);
          assertEquals(
              WorkspaceService.spec(cleared).getGeneration(),
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getGeneration());
        });
  }

  @Test
  void managedModelDiscoveryFailureDoesNotPersistCredentials() throws Exception {
    UUID id = managedFixture();
    var models =
        new WorkspaceManagedModels(
            service,
            managedCrypto,
            WorkspaceService.JSON.createObjectNode().put("modelBaseUrl", "file:///ai/v1"));
    assertFalse(models.enabled());
    assertEquals("disabled_invalid_installation", models.state());
    TenantContext.run(
        tenant,
        () -> {
          models.reconcile(
              store.tx(() -> store.instance(id)),
              managedResponse().toBuilder().setModelCredential("invalid").build());
          var row = store.tx(() -> store.instance(id));
          assertNull(row.get("managed_model_credential"));
          assertFalse(WorkspaceService.spec(row).getSecrets().hasModelCredential());
        });
  }

  @Test
  void managedPermanentDenialDoesNotBlockStartOrRestartOrRetryForever() throws Exception {
    var devices = org.mockito.Mockito.mock(auriga.iam.api.ManagedDeviceCredentials.class);
    org.mockito.Mockito.when(devices.issue(org.mockito.ArgumentMatchers.any()))
        .thenThrow(new AurigaException(auriga.common.error.CommonErrors.FORBIDDEN));
    UUID id = managedFixture();
    var network =
        new WorkspaceManagedNetwork(
            service, managedCrypto, devices, WorkspaceService.JSON.createObjectNode());
    TenantContext.run(
        tenant,
        () -> {
          network.tickTenant();
          var row = store.tx(() -> store.instance(id));
          assertTrue(service.dispatchable(row));
          assertNull(row.get("managed_credential"));
          assertEquals("disabled", row.get("managed_network_state"));
          assertEquals("permission_denied", row.get("managed_network_reason"));
          clock.now = clock.now.plusSeconds(120);
          network.tickTenant();
          org.mockito.Mockito.verify(devices).issue(org.mockito.ArgumentMatchers.any());
          service.operate(id, actor(), "restart");
          network.tickTenant();
          row = store.tx(() -> store.instance(id));
          assertTrue(service.dispatchable(row));
          assertFalse(WorkspaceService.spec(row).getSecrets().hasDeviceCredential());
          var deliveries = new NodeDeliveries(store, clock, service::dispatchable);
          UUID node = (UUID) row.get("node_id");
          assertEquals(1, store.tx(() -> deliveries.claim(node, UuidV7.next(), Set.of())).size());
        });
  }

  @Test
  void managedTransientFailureReleasesStartAfterThirtySecondsAndLateSuccessQueuesRefresh()
      throws Exception {
    var devices = org.mockito.Mockito.mock(auriga.iam.api.ManagedDeviceCredentials.class);
    org.mockito.Mockito.when(devices.issue(org.mockito.ArgumentMatchers.any()))
        .thenThrow(new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE));
    UUID id = managedFixture();
    var network =
        new WorkspaceManagedNetwork(
            service, managedCrypto, devices, WorkspaceService.JSON.createObjectNode());
    TenantContext.run(
        tenant,
        () -> {
          network.tickTenant();
          assertFalse(service.dispatchable(store.tx(() -> store.instance(id))));
          clock.now = clock.now.plusSeconds(31);
          network.tickTenant();
          var row = store.tx(() -> store.instance(id));
          assertTrue(service.dispatchable(row));
          assertNull(row.get("managed_credential"));
          assertEquals("deferred", row.get("managed_network_state"));
          assertEquals("issuer_unavailable", row.get("managed_network_reason"));
          org.mockito.Mockito.doReturn(managedResponse())
              .when(devices)
              .issue(org.mockito.ArgumentMatchers.any());
          clock.now = clock.now.plusSeconds(31);
          network.tickTenant();
          row = store.tx(() -> store.instance(id));
          assertEquals("ready", row.get("managed_network_state"));
          assertTrue(WorkspaceService.spec(row).getSecrets().hasDeviceCredential());
          assertEquals(1L, ((Number) row.get("managed_credential_version")).longValue());
          assertEquals(
              1,
              store.tx(
                  () ->
                      store.jdbc.queryForObject(
                          "SELECT count(*) FROM workspace_job WHERE tenant_id=? AND instance_id=? AND kind='restart' AND NOT done",
                          Integer.class,
                          tenant,
                          id)));
        });
  }

  @Test
  void managedRevokedBackendSessionAutomaticallyAdvancesCredentialGeneration() throws Exception {
    var devices = org.mockito.Mockito.mock(auriga.iam.api.ManagedDeviceCredentials.class);
    org.mockito.Mockito.when(devices.issue(org.mockito.ArgumentMatchers.any()))
        .thenReturn(managedResponse());
    UUID id = managedFixture();
    var network =
        new WorkspaceManagedNetwork(
            service, managedCrypto, devices, WorkspaceService.JSON.createObjectNode());
    TenantContext.run(
        tenant,
        () -> {
          network.tickTenant();
          org.mockito.Mockito.doThrow(
                  new AurigaException(auriga.common.error.CommonErrors.UNAVAILABLE))
              .when(devices)
              .issue(org.mockito.ArgumentMatchers.any());
          clock.now = clock.now.plusSeconds(31);
          network.tickTenant();
          assertEquals("deferred", store.tx(() -> store.instance(id)).get("managed_network_state"));
          assertNotNull(store.tx(() -> store.instance(id)).get("managed_credential"));
          long existingGeneration =
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getGeneration();
          org.mockito.Mockito.doReturn(managedResponse())
              .when(devices)
              .issue(org.mockito.ArgumentMatchers.any());
          clock.now = clock.now.plusSeconds(31);
          network.tickTenant();
          assertEquals("ready", store.tx(() -> store.instance(id)).get("managed_network_state"));
          assertEquals(
              existingGeneration,
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getGeneration());
          org.mockito.Mockito.doThrow(
                  new AurigaException(
                      auriga.common.error.ErrorCode.of(
                          "network.revoked", 403, io.grpc.Status.Code.PERMISSION_DENIED)))
              .when(devices)
              .issue(org.mockito.ArgumentMatchers.any());
          clock.now = clock.now.plusSeconds(31);
          network.tickTenant();
          var row = store.tx(() -> store.instance(id));
          assertEquals(2L, ((Number) row.get("managed_credential_version")).longValue());
          assertNull(row.get("managed_credential"));
          assertEquals("session_revoked", row.get("managed_network_reason"));
          org.mockito.Mockito.doReturn(managedResponse())
              .when(devices)
              .issue(org.mockito.ArgumentMatchers.any());
          network.tickTenant();
          row = store.tx(() -> store.instance(id));
          assertEquals("ready", row.get("managed_network_state"));
          assertTrue(WorkspaceService.spec(row).getSecrets().hasDeviceCredential());
        });
  }

  AurigaPrincipal actor() {
    return new AurigaPrincipal(
        owner.toString(),
        tenant,
        PrincipalType.USER,
        TokenContext.PORTAL,
        null,
        null,
        "member",
        List.of(),
        Set.of(),
        clock.instant(),
        null,
        UuidV7.next().toString());
  }

  NodeEnrollment.Token token() {
    return TenantContext.call(tenant, () -> enrollment.createToken("test", 5, owner));
  }

  JoinRequest joinRequest(String token, KeyPair key) throws Exception {
    return JoinRequest.newBuilder()
        .setToken(token)
        .setCsr(ByteString.copyFrom(TestPki.csr(key)))
        .setSealingPublicKey(
            ByteString.copyFrom(
                WorkspaceCrypto.hpke()
                    .serializePublicKey(WorkspaceCrypto.hpke().generatePrivateKey().getPublic())))
        .setOs("linux")
        .setArch("amd64")
        .setHostname("example-node")
        .setAgentVersion("1.0.0")
        .build();
  }

  @Test
  void ingressHelloAndRouteRecoveryMigrationDeletion() throws Exception {
    var request = joinRequest(token().token(), TestPki.key());
    var joined = enrollment.join(request);
    UUID node = UUID.fromString(joined.getNodeId());
    var fake = new FakeNode();
    var context =
        Context.current()
            .withValue(NodeSessions.PEER, NodeCa.parse(joined.getCertificateChain().toByteArray()));
    var stream = context.call(() -> sessions.session(fake));
    stream.onNext(
        SessionRequest.newBuilder()
            .setHello(
                Hello.newBuilder()
                    .setNodeId(node.toString())
                    .setProtocolVersion(1)
                    .setOs("linux")
                    .setArch("amd64")
                    .setIngressEndpoint("https://node.example.com:7443")
                    .addDrivers(RuntimeKind.RUNTIME_KIND_DOCKER)
                    .setCapacity(
                        Capacity.newBuilder().setCpuMillis(10000).setMemoryMb(8192).setDiskGb(100))
                    .setSealingKeyId(
                        HexFormat.of()
                            .formatHex(
                                WorkspaceCrypto.hash(request.getSealingPublicKey().toByteArray()))
                            .substring(0, 16)))
            .build());
    assertTrue(fake.next().hasWelcome());
    assertEquals(
        "https://node.example.com:7443",
        store.in(tenant, () -> store.node(node).get("ingress_endpoint")));
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    assertEquals(node, store.in(tenant, () -> store.instance(instance).get("node_id")));
    var generation =
        store.in(tenant, () -> ((Number) store.instance(instance).get("generation")).longValue());
    TenantContext.run(
        tenant,
        () ->
            service.status(
                node,
                InstanceStatus.newBuilder()
                    .setInstanceId(instance.toString())
                    .setObservedGeneration(generation)
                    .setPhase(InstancePhase.INSTANCE_PHASE_RUNNING)
                    .setReady(true)
                    .build()));
    // Publishing is separate from business transactions. Simulate initial NATS outage.
    try (var unavailable =
        new WorkspaceRoutes(
            store,
            () -> {
              throw new IllegalStateException("offline");
            })) {
      assertDoesNotThrow(unavailable::refresh);
      assertEquals("running", store.in(tenant, () -> store.instance(instance).get("phase")));
    }
    String nats = auriga.testsupport.NatsExtension.url();
    try (var reader = io.nats.client.Nats.connect(nats);
        var routes = WorkspaceRoutes.configured(store, nats, "", "", false)) {
      routes.refresh();
      var kv = reader.keyValue(WorkspaceRoutes.BUCKET);
      var first = WorkspaceService.JSON.readTree(kv.get(instance.toString()).getValue());
      assertEquals(node.toString(), first.path("nodeId").asText());
      assertEquals(owner.toString(), first.path("ownerId").asText());
      assertEquals("running", first.path("state").asText());
      // A rolled back change must not leak into routing.
      assertThrows(
          IllegalStateException.class,
          () ->
              store.in(
                  tenant,
                  () -> {
                    store.jdbc.update(
                        "UPDATE node SET ingress_endpoint=? WHERE tenant_id=? AND id=?",
                        "https://rolled-back.example.com:7443",
                        tenant,
                        node);
                    throw new IllegalStateException("rollback");
                  }));
      routes.refresh();
      assertEquals(
          "https://node.example.com:7443",
          WorkspaceService.JSON
              .readTree(kv.get(instance.toString()).getValue())
              .path("ingress")
              .asText());
      // Changed node/endpoint is picked up from committed state, including after publisher restart.
      UUID replacement =
          UUID.fromString(enrollment.join(joinRequest(token().token(), TestPki.key())).getNodeId());
      store.in(
          tenant,
          () -> {
            store.jdbc.update(
                "UPDATE node SET ingress_endpoint=?,last_seen_at=? WHERE tenant_id=? AND id=?",
                "npipe:////./pipe/replacement",
                WorkspaceStore.time(clock.instant()),
                tenant,
                replacement);
            return store.jdbc.update(
                "UPDATE instance SET node_id=?,generation=generation+1 WHERE tenant_id=? AND id=?",
                replacement,
                tenant,
                instance);
          });
      try (var restarted = WorkspaceRoutes.configured(store, nats, "", "", false)) {
        restarted.refresh();
      }
      var migrated = WorkspaceService.JSON.readTree(kv.get(instance.toString()).getValue());
      assertEquals(replacement.toString(), migrated.path("nodeId").asText());
      assertEquals("npipe:////./pipe/replacement", migrated.path("ingress").asText());
      TenantContext.run(
          tenant, () -> new WorkspaceAdmin(service, inputs).delete(instance, false, owner));
      routes.refresh();
      assertTrue(
          kv.get(instance.toString()) == null
              || kv.get(instance.toString()).getOperation()
                  != io.nats.client.api.KeyValueOperation.PUT);
    }
    stream.onCompleted();
  }

  @Test
  void helloRejectsInvalidIngressScheme() throws Exception {
    var request = joinRequest(token().token(), TestPki.key());
    var joined = enrollment.join(request);
    var fake = new FakeNode();
    var context =
        Context.current()
            .withValue(NodeSessions.PEER, NodeCa.parse(joined.getCertificateChain().toByteArray()));
    var stream = context.call(() -> sessions.session(fake));
    stream.onNext(
        SessionRequest.newBuilder()
            .setHello(
                Hello.newBuilder()
                    .setNodeId(joined.getNodeId())
                    .setProtocolVersion(1)
                    .setIngressEndpoint("http://node.example.com:7443"))
            .build());
    assertEquals(Status.Code.INVALID_ARGUMENT, fake.error.get(5, TimeUnit.SECONDS).getCode());
  }

  @ParameterizedTest
  @ValueSource(strings = {"running", "starting", "stopped", "requested_same"})
  void sameNodeInventoryRecoversOfflineMigrationAndFormalRoute(String state) throws Exception {
    var control = new RecoveryControl(tenant);
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    if (state.equals("stopped"))
      TenantContext.run(tenant, () -> service.operate(instance, actor(), "stop"));
    if (state.equals("requested_same"))
      TenantContext.run(
          tenant,
          () ->
              new WorkspaceAdmin(service, inputs)
                  .patch(
                      instance,
                      WorkspaceService.JSON
                          .createObjectNode()
                          .put("nodeId", control.node.toString()),
                      null));
    var before = store.in(tenant, () -> store.instance(instance));
    long generation = ((Number) before.get("generation")).longValue();
    var status =
        InstanceStatus.newBuilder()
            .setInstanceId(instance.toString())
            .setObservedGeneration(generation)
            .setPhase(
                state.equals("stopped")
                    ? InstancePhase.INSTANCE_PHASE_STOPPED
                    : InstancePhase.INSTANCE_PHASE_RUNNING)
            .setReady(!state.equals("starting") && !state.equals("stopped"))
            .build();
    control.stream.onNext(
        SessionRequest.newBuilder()
            .setInventory(Inventory.newBuilder().addInstances(status))
            .build());
    markNodeOffline(control.node);
    assertEquals(true, store.in(tenant, () -> store.instance(instance).get("migration_pending")));

    String nats = auriga.testsupport.NatsExtension.url();
    try (var reader = io.nats.client.Nats.connect(nats);
        var routes = WorkspaceRoutes.configured(store, nats, "", "", false)) {
      routes.refresh();
      var kv = reader.keyValue(WorkspaceRoutes.BUCKET);
      var failed = WorkspaceService.JSON.readTree(kv.get(instance.toString()).getValue());
      assertEquals("failed", failed.path("state").asText());
      long failedRevision = kv.get(instance.toString()).getRevision();
      control.reconnect();
      // Hello proves the control connection is live, not that this instance is reconciled.
      TenantContext.run(tenant, service::tickTenant);
      assertEquals(true, store.in(tenant, () -> store.instance(instance).get("migration_pending")));
      TenantContext.run(
          tenant,
          () ->
              service.heartbeat(
                  store.tx(() -> store.instance(instance)),
                  new HeartbeatRequest(
                      "test",
                      "test",
                      new HeartbeatRequestActivity(0, 0, 0, 0),
                      new HeartbeatRequestHealth(true))));
      assertEquals(true, store.in(tenant, () -> store.instance(instance).get("migration_pending")));
      routes.refresh();
      assertEquals(
          "failed",
          WorkspaceService.JSON
              .readTree(kv.get(instance.toString()).getValue())
              .path("state")
              .asText());

      // Reconnect inventory is sent even when the actual instance status did not change.
      control.stream.onNext(
          SessionRequest.newBuilder()
              .setInventory(Inventory.newBuilder().addInstances(status))
              .build());
      assertFalse(control.fake.error.isDone());
      var recovered = store.in(tenant, () -> store.instance(instance));
      assertEquals(false, recovered.get("migration_pending"));
      assertEquals(control.node, recovered.get("node_id"));
      assertEquals(before.get("requested_node_id"), recovered.get("requested_node_id"));
      assertEquals(generation, ((Number) recovered.get("generation")).longValue());
      assertArrayEquals((byte[]) before.get("spec"), (byte[]) recovered.get("spec"));
      routes.refresh();
      var route = WorkspaceService.JSON.readTree(kv.get(instance.toString()).getValue());
      assertEquals(
          state.equals("requested_same") ? "running" : state, route.path("state").asText());
      assertEquals(tenant.toString(), route.path("tenantId").asText());
      assertEquals(owner.toString(), route.path("ownerId").asText());
      assertEquals(control.node.toString(), route.path("nodeId").asText());
      assertEquals(generation, route.path("generation").asLong());
      assertTrue(kv.get(instance.toString()).getRevision() > failedRevision);
      long recoveredRevision = kv.get(instance.toString()).getRevision();
      TenantContext.run(tenant, service::tickTenant);
      routes.refresh();
      assertEquals(recoveredRevision, kv.get(instance.toString()).getRevision());
    }
    control.stream.onCompleted();
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "draining",
        "unschedulable",
        "requested_other",
        "revoked",
        "deleted",
        "stale_node",
        "wrong_node",
        "old_generation",
        "pending_previous",
        "cross_tenant",
        "expired_session"
      })
  void offlineMigrationRecoveryRetainsExplicitAndUntrustedBlockers(String blocker)
      throws Exception {
    var control = new RecoveryControl(tenant);
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    long generation =
        store.in(tenant, () -> ((Number) store.instance(instance).get("generation")).longValue());
    var status =
        InstanceStatus.newBuilder()
            .setInstanceId(instance.toString())
            .setObservedGeneration(generation)
            .setPhase(InstancePhase.INSTANCE_PHASE_RUNNING)
            .setReady(true)
            .setUpdatedAt(NodeEnrollment.timestamp(clock.instant().minusSeconds(1)))
            .build();
    control.stream.onNext(
        SessionRequest.newBuilder()
            .setInventory(Inventory.newBuilder().addInstances(status))
            .build());
    markNodeOffline(control.node);
    if (!blocker.equals("stale_node")) {
      control.reconnect();
      control.stream.onNext(
          SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
    }
    var admin = new WorkspaceAdmin(service, inputs);
    RecoveryControl reporter = control;
    switch (blocker) {
      case "draining" -> TenantContext.run(tenant, () -> admin.node(control.node, null, true));
      case "unschedulable" ->
          TenantContext.run(
              tenant,
              () ->
                  admin.node(
                      control.node,
                      new auriga.workspace.web.model.UpdateNodeRequest().schedulable(false),
                      false));
      case "requested_other" -> {
        var other = new RecoveryControl(tenant);
        TenantContext.run(
            tenant,
            () ->
                admin.patch(
                    instance,
                    WorkspaceService.JSON.createObjectNode().put("nodeId", other.node.toString()),
                    null));
        other.stream.onCompleted();
      }
      case "revoked" -> TenantContext.run(tenant, () -> admin.revoke(control.node, true));
      case "deleted" -> TenantContext.run(tenant, () -> admin.delete(instance, false, owner));
      case "wrong_node", "cross_tenant" -> {
        reporter = new RecoveryControl(blocker.equals("cross_tenant") ? UuidV7.next() : tenant);
        reporter.stream.onNext(
            SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
      }
      case "old_generation" ->
          status = status.toBuilder().setObservedGeneration(generation - 1).build();
      case "pending_previous" -> {
        store.in(
            tenant,
            () -> {
              var row = store.instance(instance);
              service.saveSpec(
                  row,
                  WorkspaceService.spec(row).toBuilder().setGeneration(generation + 1).build());
              return null;
            });
        status = status.toBuilder().setPhase(InstancePhase.INSTANCE_PHASE_PENDING_RESTART).build();
      }
      case "expired_session" ->
          store.in(
              tenant,
              () ->
                  store.jdbc.update(
                      "UPDATE node_session SET expires_at=CURRENT_TIMESTAMP-INTERVAL '1 second' WHERE tenant_id=? AND node_id=?",
                      tenant,
                      control.node));
      default -> {}
    }
    // Reach the explicit blockers, rather than being rejected first as an undated/equal replay.
    status = status.toBuilder().setUpdatedAt(NodeEnrollment.timestamp(clock.instant())).build();
    reporter.stream.onNext(SessionRequest.newBuilder().setStatus(status).build());
    if (blocker.equals("revoked"))
      assertEquals(
          Status.Code.UNAUTHENTICATED, control.fake.error.get(5, TimeUnit.SECONDS).getCode());
    else if (blocker.equals("expired_session"))
      assertEquals(Status.Code.ABORTED, control.fake.error.get(5, TimeUnit.SECONDS).getCode());
    else assertFalse(reporter.fake.error.isDone());
    assertEquals(
        true,
        store.in(
            tenant,
            () ->
                store
                    .one("SELECT * FROM instance WHERE tenant_id=? AND id=?", tenant, instance)
                    .get("migration_pending")),
        blocker);
    reporter.stream.onCompleted();
    control.stream.onCompleted();
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "older",
        "equal",
        "nanoseconds",
        "missing_status",
        "zero_status",
        "invalid_status",
        "future_status",
        "missing_inventory",
        "future_inventory",
        "zero_inventory",
        "invalid_inventory",
        "negative_clock",
        "skew_limit",
        "over_skew_limit"
      })
  void reconnectInventoryFencesQueuedReadyAndAllowsFreshRecovery(String timing) throws Exception {
    var control = new RecoveryControl(tenant);
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    long generation =
        store.in(tenant, () -> ((Number) store.instance(instance).get("generation")).longValue());
    Instant old = clock.instant().minusSeconds(120);
    if (timing.equals("nanoseconds"))
      old = old.truncatedTo(java.time.temporal.ChronoUnit.MICROS).plusNanos(123);
    var queued =
        InstanceStatus.newBuilder()
            .setInstanceId(instance.toString())
            .setObservedGeneration(generation)
            .setPhase(InstancePhase.INSTANCE_PHASE_RUNNING)
            .setReady(true)
            .setUpdatedAt(NodeEnrollment.timestamp(old))
            .build();
    control.stream.onNext(
        SessionRequest.newBuilder()
            .setInventory(Inventory.newBuilder().addInstances(queued))
            .build());
    markNodeOffline(control.node);
    try (var reader = io.nats.client.Nats.connect(auriga.testsupport.NatsExtension.url());
        var routes =
            WorkspaceRoutes.configured(
                store, auriga.testsupport.NatsExtension.url(), "", "", false)) {
      routes.refresh();
      var kv = reader.keyValue(WorkspaceRoutes.BUCKET);
      assertEquals(
          "failed",
          WorkspaceService.JSON
              .readTree(kv.get(instance.toString()).getValue())
              .path("state")
              .asText());
      control.reconnect();
      var inventory = queued.toBuilder().setReady(false);
      if (timing.equals("older")) inventory.setUpdatedAt(NodeEnrollment.timestamp(clock.instant()));
      if (timing.equals("missing_inventory")) inventory.clearUpdatedAt();
      if (timing.equals("future_inventory"))
        inventory.setUpdatedAt(
            NodeEnrollment.timestamp(clock.instant().plus(Duration.ofDays(365))));
      if (timing.equals("zero_inventory"))
        inventory.setUpdatedAt(com.google.protobuf.Timestamp.getDefaultInstance());
      if (timing.equals("invalid_inventory"))
        inventory.setUpdatedAt(
            com.google.protobuf.Timestamp.newBuilder()
                .setSeconds(Long.MAX_VALUE)
                .setNanos(1_000_000_000));
      control.stream.onNext(
          SessionRequest.newBuilder()
              .setInventory(Inventory.newBuilder().addInstances(inventory))
              .build());
      routes.refresh();
      assertEquals(
          false, store.in(tenant, () -> store.instance(instance).get("migration_pending")));
      assertEquals(
          "starting",
          WorkspaceService.JSON
              .readTree(kv.get(instance.toString()).getValue())
              .path("state")
              .asText());
      long revision = kv.get(instance.toString()).getRevision();
      var stale = queued.toBuilder();
      if (timing.equals("missing_status")) stale.clearUpdatedAt();
      if (timing.equals("zero_status"))
        stale.setUpdatedAt(com.google.protobuf.Timestamp.getDefaultInstance());
      if (timing.equals("invalid_status"))
        stale.setUpdatedAt(
            com.google.protobuf.Timestamp.newBuilder()
                .setSeconds(old.getEpochSecond())
                .setNanos(-1));
      if (timing.equals("future_status"))
        stale.setUpdatedAt(NodeEnrollment.timestamp(clock.instant().plus(Duration.ofDays(365))));
      if (timing.equals("over_skew_limit"))
        stale.setUpdatedAt(NodeEnrollment.timestamp(clock.instant().plusSeconds(60).plusNanos(1)));
      control.stream.onNext(SessionRequest.newBuilder().setStatus(stale).build());
      assertFalse(control.fake.error.isDone());
      assertEquals(false, store.in(tenant, () -> store.instance(instance).get("ready")), timing);
      routes.refresh();
      assertEquals(revision, kv.get(instance.toString()).getRevision(), timing);
      // A small positive node clock offset is valid; a rejected far-future frame must not poison
      // it.
      var fresh =
          queued.toBuilder()
              .setUpdatedAt(NodeEnrollment.timestamp(clock.instant().plusSeconds(30)))
              .build();
      if (timing.equals("negative_clock"))
        fresh =
            fresh.toBuilder()
                .setUpdatedAt(NodeEnrollment.timestamp(clock.instant().minusSeconds(30)))
                .build();
      if (timing.equals("skew_limit"))
        fresh =
            fresh.toBuilder()
                .setUpdatedAt(NodeEnrollment.timestamp(clock.instant().plusSeconds(60)))
                .build();
      control.stream.onNext(SessionRequest.newBuilder().setStatus(fresh).build());
      if (Set.of("missing_inventory", "future_inventory", "zero_inventory", "invalid_inventory")
          .contains(timing)) {
        assertEquals(false, store.in(tenant, () -> store.instance(instance).get("ready")));
        // An unknown Inventory clock needs a conservative barrier; re-inspection restores now.
        control.stream.onNext(
            SessionRequest.newBuilder()
                .setInventory(Inventory.newBuilder().addInstances(fresh))
                .build());
      }
      assertEquals(true, store.in(tenant, () -> store.instance(instance).get("ready")), timing);
      routes.refresh();
      assertEquals(
          "running",
          WorkspaceService.JSON
              .readTree(kv.get(instance.toString()).getValue())
              .path("state")
              .asText());
      assertTrue(kv.get(instance.toString()).getRevision() > revision);
      // Replay and old-generation reports cannot undo the newer observation.
      control.stream.onNext(SessionRequest.newBuilder().setStatus(inventory).build());
      control.stream.onNext(
          SessionRequest.newBuilder()
              .setStatus(fresh.toBuilder().setObservedGeneration(generation - 1).setReady(false))
              .build());
      assertEquals(true, store.in(tenant, () -> store.instance(instance).get("ready")));
      if (timing.equals("equal")) {
        markNodeOffline(control.node);
        control.reconnect();
        control.stream.onNext(
            SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
        control.stream.onNext(SessionRequest.newBuilder().setStatus(fresh).build());
        assertEquals(
            true, store.in(tenant, () -> store.instance(instance).get("migration_pending")));
        routes.refresh();
        assertEquals(
            "failed",
            WorkspaceService.JSON
                .readTree(kv.get(instance.toString()).getValue())
                .path("state")
                .asText());
        control.stream.onNext(
            SessionRequest.newBuilder()
                .setStatus(
                    fresh.toBuilder()
                        .setUpdatedAt(NodeEnrollment.timestamp(clock.instant().plusSeconds(31))))
                .build());
        assertEquals(
            false, store.in(tenant, () -> store.instance(instance).get("migration_pending")));
        routes.refresh();
        assertEquals(
            "running",
            WorkspaceService.JSON
                .readTree(kv.get(instance.toString()).getValue())
                .path("state")
                .asText());
      }
    } finally {
      control.stream.onCompleted();
    }
  }

  @ParameterizedTest
  @ValueSource(strings = {"missing", "future"})
  void invalidInventoryTimeFencesClockAheadQueueWithoutPermanentLock(String timing)
      throws Exception {
    var control = new RecoveryControl(tenant);
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    long generation =
        store.in(tenant, () -> ((Number) store.instance(instance).get("generation")).longValue());
    var queued =
        InstanceStatus.newBuilder()
            .setInstanceId(instance.toString())
            .setObservedGeneration(generation)
            .setPhase(InstancePhase.INSTANCE_PHASE_RUNNING)
            .setReady(true)
            .setUpdatedAt(NodeEnrollment.timestamp(clock.instant().plusSeconds(29)))
            .build();
    control.stream.onNext(
        SessionRequest.newBuilder()
            .setInventory(Inventory.newBuilder().addInstances(queued))
            .build());
    markNodeOffline(control.node);
    control.reconnect();
    var inspected = queued.toBuilder().setReady(false).clearUpdatedAt();
    if (timing.equals("future"))
      inspected.setUpdatedAt(NodeEnrollment.timestamp(clock.instant().plus(Duration.ofDays(365))));
    control.stream.onNext(
        SessionRequest.newBuilder()
            .setInventory(Inventory.newBuilder().addInstances(inspected))
            .build());
    try (var reader = io.nats.client.Nats.connect(auriga.testsupport.NatsExtension.url());
        var routes =
            WorkspaceRoutes.configured(
                store, auriga.testsupport.NatsExtension.url(), "", "", false)) {
      routes.refresh();
      var kv = reader.keyValue(WorkspaceRoutes.BUCKET);
      long revision = kv.get(instance.toString()).getRevision();
      control.stream.onNext(SessionRequest.newBuilder().setStatus(queued).build());
      assertEquals(false, store.in(tenant, () -> store.instance(instance).get("ready")));
      routes.refresh();
      assertEquals(revision, kv.get(instance.toString()).getRevision());
      // The fallback barrier is bounded, even when the original input was a year in the future.
      clock.now = clock.instant().plusSeconds(61);
      control.stream.onNext(
          SessionRequest.newBuilder().setUsage(NodeUsage.getDefaultInstance()).build());
      control.stream.onNext(
          SessionRequest.newBuilder()
              .setStatus(queued.toBuilder().setUpdatedAt(NodeEnrollment.timestamp(clock.instant())))
              .build());
      assertEquals(true, store.in(tenant, () -> store.instance(instance).get("ready")));
      routes.refresh();
      assertEquals(
          "running",
          WorkspaceService.JSON
              .readTree(kv.get(instance.toString()).getValue())
              .path("state")
              .asText());
    } finally {
      control.stream.onCompleted();
    }
  }

  @Test
  void inventoryAndStatusOrderingIsAtomicUnderConcurrentTransactions() throws Exception {
    var control = new RecoveryControl(tenant);
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    long generation =
        store.in(tenant, () -> ((Number) store.instance(instance).get("generation")).longValue());
    var status =
        InstanceStatus.newBuilder()
            .setInstanceId(instance.toString())
            .setObservedGeneration(generation)
            .setPhase(InstancePhase.INSTANCE_PHASE_RUNNING);
    try (var executor = Executors.newVirtualThreadPerTaskExecutor();
        var reader = io.nats.client.Nats.connect(auriga.testsupport.NatsExtension.url());
        var routes =
            WorkspaceRoutes.configured(
                store, auriga.testsupport.NatsExtension.url(), "", "", false)) {
      for (int round = 0; round < 8; round++) {
        clock.now = clock.instant().plusSeconds(2);
        var initial =
            status
                .setReady(false)
                .setUpdatedAt(NodeEnrollment.timestamp(clock.instant().minusSeconds(1)))
                .build();
        control.stream.onNext(
            SessionRequest.newBuilder()
                .setInventory(Inventory.newBuilder().addInstances(initial))
                .build());
        var ready =
            status.setReady(true).setUpdatedAt(NodeEnrollment.timestamp(clock.instant())).build();
        var inspected = ready.toBuilder().setReady(false).build();
        var start = new CountDownLatch(1);
        // Exercise separate transactions rather than the stream's local synchronized monitor.
        var queued =
            executor.submit(
                () -> {
                  start.await();
                  TenantContext.run(tenant, () -> service.status(control.node, ready));
                  return null;
                });
        var inventory =
            executor.submit(
                () -> {
                  start.await();
                  TenantContext.run(tenant, () -> service.inventory(control.node, inspected));
                  return null;
                });
        start.countDown();
        queued.get(10, TimeUnit.SECONDS);
        inventory.get(10, TimeUnit.SECONDS);
        var row = store.in(tenant, () -> store.instance(instance));
        assertEquals(false, row.get("ready"));
        assertEquals(inspected, InstanceStatus.parseFrom((byte[]) row.get("status")));
        assertEquals(
            clock.instant().truncatedTo(java.time.temporal.ChronoUnit.MICROS),
            WorkspaceStore.instant(row, "status_watermark"));
      }
      routes.refresh();
      assertEquals(
          "starting",
          WorkspaceService.JSON
              .readTree(reader.keyValue(WorkspaceRoutes.BUCKET).get(instance.toString()).getValue())
              .path("state")
              .asText());
    } finally {
      control.stream.onCompleted();
    }
  }

  @Test
  void recoveryOrderingKeepsPreviousGenerationPendingRestartAndInventoryAuthority()
      throws Exception {
    var control = new RecoveryControl(tenant);
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    var original = store.in(tenant, () -> store.instance(instance));
    long generation = ((Number) original.get("generation")).longValue();
    var status =
        InstanceStatus.newBuilder()
            .setInstanceId(instance.toString())
            .setObservedGeneration(generation)
            .setPhase(InstancePhase.INSTANCE_PHASE_RUNNING)
            .setReady(true)
            .setUpdatedAt(NodeEnrollment.timestamp(clock.instant().minusSeconds(10)))
            .build();
    control.stream.onNext(
        SessionRequest.newBuilder()
            .setInventory(Inventory.newBuilder().addInstances(status))
            .build());
    markNodeOffline(control.node);
    store.in(
        tenant,
        () -> {
          service.saveSpec(
              store.instance(instance),
              WorkspaceService.spec(original).toBuilder().setGeneration(generation + 1).build());
          return null;
        });
    control.reconnect();
    var previous =
        status.toBuilder()
            .setPhase(InstancePhase.INSTANCE_PHASE_PENDING_RESTART)
            .setUpdatedAt(NodeEnrollment.timestamp(clock.instant()))
            .build();
    control.stream.onNext(
        SessionRequest.newBuilder()
            .setInventory(Inventory.newBuilder().addInstances(previous))
            .build());
    var row = store.in(tenant, () -> store.instance(instance));
    assertEquals("pending_restart", row.get("phase"));
    assertEquals(generation, ((Number) row.get("observed_generation")).longValue());
    assertEquals(false, row.get("ready"));
    assertEquals(true, row.get("migration_pending"));
    control.stream.onNext(
        SessionRequest.newBuilder()
            .setStatus(
                status.toBuilder()
                    .setUpdatedAt(NodeEnrollment.timestamp(clock.instant().plusSeconds(1))))
            .build());
    assertEquals(true, store.in(tenant, () -> store.instance(instance).get("migration_pending")));
    // Missing timestamps may initialize a new generation but cannot prove freshness to clear
    // pending.
    var current =
        status.toBuilder()
            .setObservedGeneration(generation + 1)
            .setReady(false)
            .clearUpdatedAt()
            .build();
    control.stream.onNext(SessionRequest.newBuilder().setStatus(current).build());
    assertEquals(true, store.in(tenant, () -> store.instance(instance).get("migration_pending")));
    // An authoritative Inventory can legitimately restore even a cached, absent timestamp.
    control.stream.onNext(
        SessionRequest.newBuilder()
            .setInventory(Inventory.newBuilder().addInstances(current.toBuilder().setReady(true)))
            .build());
    assertEquals(false, store.in(tenant, () -> store.instance(instance).get("migration_pending")));
    assertEquals(true, store.in(tenant, () -> store.instance(instance).get("ready")));
    control.stream.onCompleted();
  }

  void markNodeOffline(UUID node) {
    store.in(
        tenant,
        () ->
            store.jdbc.update(
                "UPDATE node SET last_seen_at=? WHERE tenant_id=? AND id=?",
                WorkspaceStore.time(clock.instant().minusSeconds(61)),
                tenant,
                node));
    TenantContext.run(tenant, service::tickTenant);
  }

  final class RecoveryControl {
    final org.bouncycastle.crypto.AsymmetricCipherKeyPair sealingKey =
        WorkspaceCrypto.hpke().generatePrivateKey();
    final UUID node;
    final Context context;
    final Hello hello;
    FakeNode fake;
    StreamObserver<SessionRequest> stream;

    RecoveryControl(UUID nodeTenant) throws Exception {
      String token =
          TenantContext.call(
              nodeTenant, () -> enrollment.createToken("recovery", 5, owner).token());
      var request =
          joinRequest(token, TestPki.key()).toBuilder()
              .setSealingPublicKey(
                  ByteString.copyFrom(
                      WorkspaceCrypto.hpke().serializePublicKey(sealingKey.getPublic())))
              .build();
      var joined = enrollment.join(request);
      node = UUID.fromString(joined.getNodeId());
      context =
          Context.current()
              .withValue(
                  NodeSessions.PEER, NodeCa.parse(joined.getCertificateChain().toByteArray()));
      hello =
          Hello.newBuilder()
              .setNodeId(node.toString())
              .setProtocolVersion(1)
              .setOs("linux")
              .setArch("amd64")
              .setIngressEndpoint("https://node.example.com:7443")
              .addDrivers(RuntimeKind.RUNTIME_KIND_DOCKER)
              .setCapacity(
                  Capacity.newBuilder().setCpuMillis(10000).setMemoryMb(8192).setDiskGb(100))
              .setSealingKeyId(
                  HexFormat.of()
                      .formatHex(WorkspaceCrypto.hash(request.getSealingPublicKey().toByteArray()))
                      .substring(0, 16))
              .build();
      reconnect();
    }

    void reconnect() throws Exception {
      if (stream != null) stream.onCompleted();
      fake = new FakeNode();
      stream = context.call(() -> sessions.session(fake));
      stream.onNext(SessionRequest.newBuilder().setHello(hello).build());
      assertTrue(fake.next().hasWelcome());
    }
  }

  @Test
  void platformRegistryRequiresRegistrationBeforeTenantTransactionAndSeparatesResourceKinds() {
    UUID id = UuidV7.next();
    store.register(id, "instance", tenant);
    store.register(id, "instance", tenant);
    assertEquals(tenant, store.route(id, "instance"));
    assertEquals(
        "common.unauthenticated",
        assertThrows(AurigaException.class, () -> store.route(id, "token")).errorCode().code());
    TenantContext.run(
        tenant,
        () ->
            store.tx(
                () -> {
                  assertThrows(
                      IllegalStateException.class, () -> store.register(id, "instance", tenant));
                  assertEquals(
                      0L,
                      store.jdbc.queryForObject(
                          "SELECT count(*) FROM workspace_registry WHERE id=?", Long.class, id));
                  return null;
                }));
  }

  @Test
  void formalDockerReleaseSupportsPinsDefaultsAndRuntimeQueriesWithoutLegacyStatement() {
    var first = service.templates.all().getFirst();
    var second = first.toBuilder();
    second.setNetwork(Network.newBuilder().setEgressProxy("http://egress.example.com:3128"));
    second.getDshBuilder().setVersion("2.0.0");
    second
        .getDshBuilder()
        .getReleaseEnvelopeBuilder()
        .setDshVersion("2.0.0")
        .setReleaseSequence(2)
        .setIssuedAt(com.google.protobuf.Timestamp.newBuilder().setSeconds(0).setNanos(123456789));
    var app =
        new WorkspaceService(
            store,
            inputs,
            new WorkspaceTemplates(List.of(first, second.build())),
            new WorkspaceCrypto(WorkspaceCrypto.random(32)),
            new OutboxEventPublisher(
                store.jdbc,
                "workspace",
                "workspace",
                new EventSchemas(),
                WorkspaceService.JSON,
                clock,
                () -> {}),
            clock);
    TenantContext.run(
        tenant,
        () -> {
          var id = (UUID) app.open(owner).instance().get("id");
          var admin = new WorkspaceAdmin(app, inputs);
          admin.patch(
              id, WorkspaceService.JSON.createObjectNode().put("dshVersionPin", "2.0.0"), null);
          var pinned = WorkspaceService.spec(store.tx(() -> store.instance(id)));
          assertEquals("2.0.0", pinned.getDsh().getVersion());
          assertEquals(second.getNetwork(), pinned.getNetwork());
          assertFalse(pinned.getDsh().hasSigned());
          admin.defaultRuntime("1.0.0");
          assertEquals(
              "2.0.0",
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getDsh().getVersion());
          admin.patch(id, WorkspaceService.JSON.createObjectNode().putNull("dshVersionPin"), null);
          assertEquals(
              first.getNetwork(),
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getNetwork());
          assertEquals(
              "1.0.0",
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getDsh().getVersion());
          admin.defaultRuntime("2.0.0");
          assertEquals(
              second.getNetwork(),
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getNetwork());
          assertEquals(
              "2.0.0",
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getDsh().getVersion());
          app.tickTenant();
          var runtimes = new WorkspaceQueries(app).runtimes();
          assertEquals("2.0.0", runtimes.getDefaultVersion());
          var runtime =
              runtimes.getItems().stream()
                  .filter(r -> r.getVersion().equals("2.0.0"))
                  .findFirst()
                  .orElseThrow();
          var artifact = runtime.getArtifacts().getFirst();
          assertEquals("linux", artifact.getOs().toString());
          assertEquals("amd64", artifact.getArch().toString());
          assertEquals("", artifact.getDigest());
          assertEquals(Instant.ofEpochSecond(0, 123456789), runtime.getCreatedAt().toInstant());
        });
  }

  WorkspaceService serviceFor(WorkspaceStore target) {
    return new WorkspaceService(
        target,
        inputs,
        service.templates,
        new WorkspaceCrypto(WorkspaceCrypto.random(32)),
        new OutboxEventPublisher(
            target.jdbc,
            "workspace",
            "workspace",
            new EventSchemas(),
            WorkspaceService.JSON,
            clock,
            () -> {}),
        clock);
  }

  @ParameterizedTest
  @ValueSource(ints = {1, 2})
  void concurrentOpenJoinAndIdempotentTokensOutnumberPoolWithoutDeadlock(int poolSize)
      throws Exception {
    policy.setMaxConcurrentStarts(100);
    List<JoinRequest> requests = new ArrayList<>();
    for (int i = 0; i < 4; i++) requests.add(joinRequest(token().token(), TestPki.key()));
    try (var pool = new com.zaxxer.hikari.HikariDataSource()) {
      pool.setDataSource(store.jdbc.getDataSource());
      pool.setMaximumPoolSize(poolSize);
      pool.setMinimumIdle(0);
      pool.setConnectionTimeout(2000);
      var small = new WorkspaceStore(new JdbcTemplate(pool), new TenantTransactionManager(pool));
      var app = serviceFor(small);
      var nodes = new NodeEnrollment(small, ca, clock, "https://127.0.0.1:7443", List.of());
      try (var workers = Executors.newVirtualThreadPerTaskExecutor()) {
        CountDownLatch ready = new CountDownLatch(12), start = new CountDownLatch(1);
        List<Future<String>> futures = new ArrayList<>();
        for (int i = 0; i < 12; i++) {
          int index = i;
          futures.add(
              workers.submit(
                  () -> {
                    ready.countDown();
                    assertTrue(start.await(10, TimeUnit.SECONDS));
                    return TenantContext.call(
                        tenant,
                        () -> {
                          if (index % 3 == 0) {
                            UUID account = UuidV7.next();
                            var opened = app.open(account);
                            assertEquals(
                                opened.instance().get("id"),
                                app.open(account).instance().get("id"));
                            return opened.instance().get("id").toString();
                          }
                          if (index % 3 == 1)
                            return nodes.join(requests.get(index / 3)).getNodeId();
                          return app.joinToken(nodes, "concurrent", 5, owner, "concurrent-key")
                              .token();
                        });
                  }));
        }
        assertTrue(ready.await(10, TimeUnit.SECONDS));
        start.countDown();
        Set<String> credentials = new HashSet<>();
        for (int i = 0; i < futures.size(); i++) {
          String value = futures.get(i).get(20, TimeUnit.SECONDS);
          if (i % 3 == 2) credentials.add(value);
        }
        assertEquals(1, credentials.size());
      }
      assertEquals(
          4L,
          small.in(
              tenant,
              () ->
                  small.jdbc.queryForObject(
                      "SELECT count(*) FROM instance WHERE tenant_id=?", Long.class, tenant)));
      assertEquals(
          4L,
          small.in(
              tenant,
              () ->
                  small.jdbc.queryForObject(
                      "SELECT count(*) FROM node WHERE tenant_id=?", Long.class, tenant)));
      assertEquals(
          5L,
          small.in(
              tenant,
              () ->
                  small.jdbc.queryForObject(
                      "SELECT count(*) FROM join_token WHERE tenant_id=?", Long.class, tenant)));
      assertEquals(0, pool.getHikariPoolMXBean().getActiveConnections());
    }
  }

  @Test
  void leasesDoNotHoldPoolConnectionsAndFenceExpiredHolders() throws Exception {
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    // A two-connection pool must support more idle sessions than connections.
    try (var pool = new com.zaxxer.hikari.HikariDataSource()) {
      pool.setDataSource(store.jdbc.getDataSource());
      pool.setMaximumPoolSize(2);
      pool.setMinimumIdle(0);
      pool.setConnectionTimeout(1000);
      var small = new WorkspaceStore(new JdbcTemplate(pool), new TenantTransactionManager(pool));
      List<NodeSessionLease> leases = new ArrayList<>();
      for (int i = 0; i < 5; i++) {
        UUID n =
            i == 0
                ? node
                : UUID.fromString(
                    enrollment.join(joinRequest(token().token(), TestPki.key())).getNodeId());
        var lease = new NodeSessionLease(small, tenant, n, UuidV7.next());
        lease.acquire();
        leases.add(lease);
        assertEquals(0, pool.getHikariPoolMXBean().getActiveConnections());
      }
      var replacement = new NodeSessionLease(small, tenant, node, UuidV7.next());
      assertEquals(
          "common.conflict",
          assertThrows(AurigaException.class, replacement::acquire).errorCode().code());
      small.in(
          tenant,
          () ->
              small.jdbc.update(
                  "UPDATE node_session SET expires_at=CURRENT_TIMESTAMP-INTERVAL '1 second' WHERE tenant_id=? AND node_id=?",
                  tenant,
                  node));
      replacement.acquire();
      assertEquals(
          "common.conflict",
          assertThrows(AurigaException.class, () -> leases.getFirst().guard(() -> true))
              .errorCode()
              .code());
      leases.getFirst().release();
      assertTrue(replacement.guard(() -> true));
      replacement.release();
      for (var lease : leases) lease.release();
    }
  }

  @Test
  void durableRestartResultsBackoffAndDeleteAcknowledgement() throws Exception {
    UUID node =
        UUID.fromString(enrollment.join(joinRequest(token().token(), TestPki.key())).getNodeId());
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    store.in(
        tenant,
        () ->
            store.jdbc.update(
                "UPDATE instance SET node_id=? WHERE tenant_id=? AND id=?",
                node,
                tenant,
                instance));
    UUID holder = UuidV7.next();
    var lease = new NodeSessionLease(store, tenant, node, holder);
    lease.acquire();
    var delivery = new NodeDeliveries(store, clock);
    TenantContext.run(tenant, () -> service.operate(instance, actor(), "restart"));
    UUID job = null;
    for (int attempt = 1; attempt <= 5; attempt++) {
      var claimed = lease.guard(() -> delivery.claim(node, holder, Set.of()));
      assertEquals(1, claimed.size());
      var d = claimed.getFirst();
      if (job == null) job = d.id();
      else assertEquals(job, d.id());
      assertEquals(attempt, d.attempt());
      assertTrue(lease.guard(() -> delivery.claim(node, holder, Set.of(d.id()))).isEmpty());
      var failed =
          CommandResult.newBuilder()
              .setCommandId(d.id().toString())
              .setInstanceId(instance.toString())
              .setOk(false)
              .build();
      lease.guard(
          () -> {
            delivery.result(node, holder, d, failed);
            return null;
          });
      assertTrue(lease.guard(() -> delivery.claim(node, holder, Set.of())).isEmpty());
      var row =
          store.in(
              tenant,
              () ->
                  store.one(
                      "SELECT * FROM workspace_job WHERE tenant_id=? AND id=?", tenant, d.id()));
      assertArrayEquals(failed.toByteArray(), (byte[]) row.get("result"));
      clock.now = clock.now.plusSeconds(301);
    }
    assertTrue(lease.guard(() -> delivery.claim(node, holder, Set.of())).isEmpty());
    UUID exhausted = job;
    assertEquals(
        true,
        store.in(
            tenant,
            () ->
                store
                    .one(
                        "SELECT * FROM workspace_job WHERE tenant_id=? AND id=?", tenant, exhausted)
                    .get("failed")));
    TenantContext.run(
        tenant, () -> new WorkspaceAdmin(service, inputs).delete(instance, false, owner));
    var deletion = lease.guard(() -> delivery.claim(node, holder, Set.of())).getFirst();
    assertEquals("delete", deletion.kind());
    var absent =
        InstanceStatus.newBuilder()
            .setInstanceId(instance.toString())
            .setObservedGeneration(deletion.generation())
            .setPhase(InstancePhase.INSTANCE_PHASE_ABSENT)
            .build();
    lease.guard(
        () -> {
          delivery.deleted(node, holder, deletion, absent);
          return null;
        });
    assertTrue(lease.guard(() -> delivery.claim(node, holder, Set.of())).isEmpty());
    lease.release();
  }

  @Test
  @ExtendWith(org.springframework.boot.test.system.OutputCaptureExtension.class)
  void commandTimeoutKeepsSessionAndExhaustedDeleteLogsWithoutReleasingCapacity(
      org.springframework.boot.test.system.CapturedOutput logs) throws Exception {
    var request = joinRequest(token().token(), TestPki.key());
    var joined = enrollment.join(request);
    UUID node = UUID.fromString(joined.getNodeId());
    var fake = new FakeNode();
    var context =
        Context.current()
            .withValue(NodeSessions.PEER, NodeCa.parse(joined.getCertificateChain().toByteArray()));
    var stream = context.call(() -> sessions.session(fake));
    stream.onNext(
        SessionRequest.newBuilder()
            .setHello(
                Hello.newBuilder()
                    .setNodeId(node.toString())
                    .setProtocolVersion(1)
                    .setSealingKeyId(
                        HexFormat.of()
                            .formatHex(
                                WorkspaceCrypto.hash(request.getSealingPublicKey().toByteArray()))
                            .substring(0, 16)))
            .build());
    assertTrue(fake.next().hasWelcome());
    stream.onNext(SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    store.in(
        tenant,
        () ->
            store.jdbc.update(
                "UPDATE instance SET node_id=? WHERE tenant_id=? AND id=?",
                node,
                tenant,
                instance));
    TenantContext.run(tenant, () -> service.operate(instance, actor(), "restart"));
    sessions.dispatch();
    SessionResponse frame;
    do {
      frame = fake.next();
    } while (!frame.hasCommand());
    String commandId = frame.getCommand().getCommandId();
    clock.now = clock.now.plusSeconds(121);
    stream.onNext(SessionRequest.newBuilder().setUsage(NodeUsage.getDefaultInstance()).build());
    sessions.expire();
    assertFalse(fake.error.isDone());
    var timedOut =
        store.in(
            tenant,
            () ->
                store.one(
                    "SELECT * FROM workspace_job WHERE tenant_id=? AND id=?",
                    tenant,
                    UUID.fromString(commandId)));
    assertEquals("common.unavailable", timedOut.get("last_error"));
    assertEquals(false, timedOut.get("done"));
    clock.now = clock.now.plusSeconds(6);
    sessions.dispatch();
    do {
      frame = fake.next();
    } while (!frame.hasCommand());
    assertEquals(commandId, frame.getCommand().getCommandId());
    stream.onNext(
        SessionRequest.newBuilder()
            .setResult(
                CommandResult.newBuilder()
                    .setCommandId(commandId)
                    .setInstanceId(instance.toString())
                    .setOk(true))
            .build());
    assertFalse(fake.error.isDone());
    TenantContext.run(
        tenant, () -> new WorkspaceAdmin(service, inputs).delete(instance, false, owner));
    UUID deletion =
        store.in(
            tenant,
            () ->
                store.jdbc.queryForObject(
                    "SELECT id FROM workspace_job WHERE tenant_id=? AND instance_id=? AND kind='delete'",
                    UUID.class,
                    tenant,
                    instance));
    for (int i = 0; i < 5; i++) {
      sessions.dispatch();
      do {
        frame = fake.next();
      } while (!frame.hasDelete());
      clock.now = clock.now.plusSeconds(121);
      stream.onNext(SessionRequest.newBuilder().setUsage(NodeUsage.getDefaultInstance()).build());
      sessions.expire();
      assertFalse(fake.error.isDone());
      clock.now = clock.now.plusSeconds(81);
      // Heartbeat before expiration checks: this test isolates command timeouts from liveness.
      stream.onNext(SessionRequest.newBuilder().setUsage(NodeUsage.getDefaultInstance()).build());
    }
    var failed =
        store.in(
            tenant,
            () ->
                store.one(
                    "SELECT * FROM workspace_job WHERE tenant_id=? AND id=?", tenant, deletion));
    assertEquals(true, failed.get("failed"));
    assertEquals(5, ((Number) failed.get("attempts")).intValue());
    assertTrue(logs.getAll().contains("Node deletion exhausted retries:"));
    assertTrue(logs.getAll().contains(deletion.toString()));
    assertEquals(
        "deleting",
        store.in(
            tenant,
            () ->
                store
                    .one("SELECT * FROM instance WHERE tenant_id=? AND id=?", tenant, instance)
                    .get("phase")));
    stream.onCompleted();
  }

  @Test
  void forceRevocationRejectsOrdinaryNonemptyRevokeAndInvalidatesStreamAndCertificate()
      throws Exception {
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    var leaf = NodeCa.parse(joined.getCertificateChain().toByteArray());
    var fake = new FakeNode();
    var context = Context.current().withValue(NodeSessions.PEER, leaf);
    context.call(() -> sessions.session(fake));
    UUID instance =
        TenantContext.call(tenant, () -> (UUID) service.open(owner).instance().get("id"));
    store.in(
        tenant,
        () ->
            store.jdbc.update(
                "UPDATE instance SET node_id=?,ready=true WHERE tenant_id=? AND id=?",
                node,
                tenant,
                instance));
    TenantContext.run(
        tenant,
        () -> {
          var admin = new WorkspaceAdmin(service, inputs);
          assertEquals(
              "workspace.node_not_empty",
              assertThrows(AurigaException.class, () -> admin.revoke(node)).errorCode().code());
          assertFalse(fake.error.isDone());
          admin.revoke(node, true);
        });
    assertEquals(Status.Code.UNAUTHENTICATED, fake.error.get(5, TimeUnit.SECONDS).getCode());
    assertEquals(true, store.in(tenant, () -> store.instance(instance).get("migration_pending")));
    assertEquals(false, store.in(tenant, () -> store.instance(instance).get("ready")));
    assertEquals(
        "common.unauthenticated",
        assertThrows(AurigaException.class, () -> enrollment.identity(leaf)).errorCode().code());
    var rejected = new FakeNode();
    context.call(() -> sessions.session(rejected));
    assertEquals(Status.Code.UNAUTHENTICATED, rejected.error.get(5, TimeUnit.SECONDS).getCode());
    assertEquals(
        1L,
        store.in(
            tenant,
            () ->
                store.jdbc.queryForObject(
                    "SELECT count(*) FROM outbox_event WHERE tenant_id=? AND event_type=? AND subject_key=?",
                    Long.class,
                    tenant,
                    EventEnvelope.AUDIT_TYPE,
                    node.toString())));
  }

  @Test
  void tokenReplayAndExpiryRejectedWithExactCode() throws Exception {
    var token = token();
    var request = joinRequest(token.token(), TestPki.key());
    enrollment.join(request);
    assertEquals(
        "common.unauthenticated",
        assertThrows(AurigaException.class, () -> enrollment.join(request)).errorCode().code());
    var expired = joinRequest(token().token(), TestPki.key());
    clock.now = clock.now.plusSeconds(301);
    assertEquals(
        "common.unauthenticated",
        assertThrows(AurigaException.class, () -> enrollment.join(expired)).errorCode().code());
  }

  @Test
  void quotaAdmissionAndCrossTenantIsolation() {
    TenantContext.run(
        tenant,
        () -> {
          var opened = service.open(owner);
          UUID id = (UUID) opened.instance().get("id");
          assertEquals(7, id.version());
          assertFalse(service.open(owner).created());
          assertEquals(
              "workspace.admission_full",
              assertThrows(AurigaException.class, () -> service.open(UuidV7.next()))
                  .errorCode()
                  .code());
          UUID other = UuidV7.next();
          assertEquals(
              "common.not_found",
              assertThrows(AurigaException.class, () -> store.in(other, () -> store.instance(id)))
                  .errorCode()
                  .code());
          assertEquals(
              0,
              store.in(
                  other,
                  () -> store.jdbc.update("UPDATE instance SET name='forbidden' WHERE id=?", id)));
          var original = opened.instance();
          var rls =
              assertThrows(
                  org.springframework.dao.DataAccessException.class,
                  () ->
                      store.in(
                          other,
                          () ->
                              store.jdbc.update(
                                  "INSERT INTO instance(id,tenant_id,owner_id,name,spec,generation,token_hash,token_encrypted,last_activity_at,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?,?,?,?)",
                                  UuidV7.next(),
                                  tenant,
                                  UuidV7.next(),
                                  "forbidden",
                                  original.get("spec"),
                                  original.get("token_hash"),
                                  original.get("token_encrypted"),
                                  original.get("last_activity_at"),
                                  original.get("created_at"),
                                  original.get("updated_at"))));
          assertEquals("42501", ((java.sql.SQLException) rls.getMostSpecificCause()).getSQLState());
          assertEquals(
              "common.not_found",
              assertThrows(
                      AurigaException.class,
                      () ->
                          store.tx(
                              () ->
                                  service.owned(
                                      id,
                                      new AurigaPrincipal(
                                          other.toString(),
                                          tenant,
                                          PrincipalType.USER,
                                          TokenContext.PORTAL,
                                          null,
                                          null,
                                          "member",
                                          List.of(),
                                          Set.of(),
                                          clock.instant(),
                                          null,
                                          "other"))))
                  .errorCode()
                  .code());
          quota = InstanceQuota.newBuilder().setMaxInstances(0).build();
          assertEquals(
              "workspace.not_allowed",
              assertThrows(AurigaException.class, () -> service.open(UuidV7.next()))
                  .errorCode()
                  .code());
        });
  }

  @Test
  void instanceSecretIsTenantBoundAndRevokedOnDelete() {
    TenantContext.run(
        tenant,
        () -> {
          var opened = service.open(owner);
          var row = opened.instance();
          assertFalse(
              Arrays.equals((byte[]) row.get("token_hash"), (byte[]) row.get("token_encrypted")));
          var admin =
              new WorkspaceAdmin(
                  service,
                  new WorkspaceInputs() {
                    public Member member(UUID t, UUID o) {
                      throw new UnsupportedOperationException();
                    }

                    public InstanceQuota quota(UUID t, UUID o) {
                      return quota;
                    }

                    public WorkspacePolicy policy(UUID t) {
                      return policy;
                    }
                  });
          admin.delete((UUID) row.get("id"), false, owner);
          assertEquals(
              "common.not_found",
              assertThrows(
                      AurigaException.class,
                      () -> store.tx(() -> store.instance((UUID) row.get("id"))))
                  .errorCode()
                  .code());
        });
  }

  @ParameterizedTest
  @ValueSource(ints = {0, 123456499, 123456500, 999999999})
  void persistedLifecycleUsesClockAndDoesNotExecuteRuntimeCommands(int nanos) throws Exception {
    // PostgreSQL stores microseconds and rounds finer timestamps. An exact timeout fixture
    // must use representable instants: Linux Instant.now() can have sub-microsecond precision.
    clock.now =
        clock
            .instant()
            .truncatedTo(java.time.temporal.ChronoUnit.SECONDS)
            .plusNanos(nanos)
            .truncatedTo(java.time.temporal.ChronoUnit.MICROS);
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    TenantContext.run(
        tenant,
        () -> {
          var opened = service.open(owner);
          UUID id = (UUID) opened.instance().get("id");
          store.tx(
              () ->
                  store.jdbc.update(
                      "UPDATE instance SET node_id=?,phase='running',ready=true,last_activity_at=?,plugin_seen_at=?,cpu_seen_at=?,plugin_active=false,cpu_active=false WHERE tenant_id=? AND id=?",
                      node,
                      auriga.workspace.persistence.WorkspaceStore.time(
                          clock.instant().minusSeconds(1800)),
                      auriga.workspace.persistence.WorkspaceStore.time(clock.instant()),
                      auriga.workspace.persistence.WorkspaceStore.time(clock.instant()),
                      tenant,
                      id));
          assertEquals(
              clock.instant().minusSeconds(1800),
              auriga.workspace.persistence.WorkspaceStore.instant(
                  store.tx(() -> store.instance(id)), "last_activity_at"));
          clock.now = clock.now.minusNanos(1000);
          service.tickTenant();
          assertEquals(
              DesiredState.DESIRED_STATE_RUNNING,
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getDesired());
          clock.now = clock.now.plusNanos(1000);
          service.tickTenant();
          var stopped = store.tx(() -> store.instance(id));
          assertEquals(
              DesiredState.DESIRED_STATE_STOPPED, WorkspaceService.spec(stopped).getDesired());
          assertEquals("running", stopped.get("phase"));
          long generation = WorkspaceService.spec(stopped).getGeneration();
          service.wake(
              node,
              WakeSchedule.newBuilder()
                  .setInstanceId(id.toString())
                  .setNextWakeAt(NodeEnrollment.timestamp(clock.instant().plusSeconds(121)))
                  .build());
          service.tickTenant();
          assertEquals(
              generation,
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getGeneration());
          clock.now = clock.now.plusSeconds(1);
          service.tickTenant();
          assertEquals(
              DesiredState.DESIRED_STATE_RUNNING,
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getDesired());
          store.tx(
              () ->
                  store.jdbc.update(
                      "UPDATE instance SET always_on=true,last_activity_at=? WHERE tenant_id=? AND id=?",
                      auriga.workspace.persistence.WorkspaceStore.time(
                          clock.instant().minusSeconds(1800)),
                      tenant,
                      id));
          service.tickTenant();
          assertEquals(
              DesiredState.DESIRED_STATE_RUNNING,
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getDesired());
        });
  }

  @Test
  void lifecyclePolicyChangeAffectsReclamation() throws Exception {
    policy.idleMinutes(30);
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    TenantContext.run(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          Instant activity = clock.instant().minusSeconds(600);
          markRunningIdle(node, id, activity);
          service.tickTenant();
          assertEquals(DesiredState.DESIRED_STATE_RUNNING, desired(id));
          policy.idleMinutes(5);
          // Always-on is an explicit exception, even after reducing the timeout.
          store.tx(
              () ->
                  store.jdbc.update(
                      "UPDATE instance SET always_on=true WHERE tenant_id=? AND id=?", tenant, id));
          markRunningIdle(node, id, activity);
          service.tickTenant();
          assertEquals(DesiredState.DESIRED_STATE_RUNNING, desired(id));
          store.tx(
              () ->
                  store.jdbc.update(
                      "UPDATE instance SET always_on=false WHERE tenant_id=? AND id=?",
                      tenant,
                      id));
          markRunningIdle(node, id, activity);
          service.tickTenant();
          assertEquals(DesiredState.DESIRED_STATE_STOPPED, desired(id));
        });
  }

  private void markRunningIdle(UUID node, UUID id, Instant activity) {
    store.tx(
        () ->
            store.jdbc.update(
                "UPDATE instance SET node_id=?,phase='running',ready=true,last_activity_at=?,plugin_seen_at=?,cpu_seen_at=?,plugin_active=false,cpu_active=false WHERE tenant_id=? AND id=?",
                node,
                WorkspaceStore.time(activity),
                WorkspaceStore.time(clock.instant()),
                WorkspaceStore.time(clock.instant()),
                tenant,
                id));
  }

  private List<Instant> openWakeJobs(UUID id) {
    return store.tx(
        () ->
            store
                .jdbc
                .queryForList(
                    "SELECT due_at FROM workspace_job WHERE tenant_id=? AND instance_id=? AND kind='wake' AND NOT done ORDER BY due_at",
                    tenant,
                    id)
                .stream()
                .map(r -> WorkspaceStore.instant(r, "due_at"))
                .toList());
  }

  @ParameterizedTest
  @ValueSource(
      strings = {"runningTurns", "openTerminals", "activeImBots", "connectedClients", "health"})
  void heartbeatUnknownOrUnhealthyProtectsWithoutInventingActivityAndRecovers(String failure)
      throws Exception {
    clock.now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.MICROS);
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    TenantContext.run(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          Instant historical = clock.instant().minusSeconds(1801);
          markRunningIdle(node, id, historical);
          for (int step = 0; step < 3; step++) {
            clock.now = clock.now.plusSeconds(60);
            store.tx(
                () ->
                    store.jdbc.update(
                        "UPDATE instance SET cpu_seen_at=? WHERE tenant_id=? AND id=?",
                        WorkspaceStore.time(clock.instant()),
                        tenant,
                        id));
            var values = new LinkedHashMap<String, Object>();
            for (String name :
                List.of("runningTurns", "openTerminals", "activeImBots", "connectedClients"))
              values.put(name, name.equals(failure) ? null : 0);
            var request =
                WorkspaceService.JSON.convertValue(
                    Map.of(
                        "pluginVersion",
                        "test",
                        "dshVersion",
                        "test",
                        "activity",
                        values,
                        "health",
                        Map.of("ok", !failure.equals("health"))),
                    HeartbeatRequest.class);
            service.heartbeat(store.tx(() -> store.instance(id)), request);
            var row = store.tx(() -> store.instance(id));
            assertEquals(clock.instant(), WorkspaceStore.instant(row, "plugin_seen_at"));
            assertEquals(historical, WorkspaceStore.instant(row, "last_activity_at"));
            service.tickTenant();
            assertEquals(DesiredState.DESIRED_STATE_RUNNING, desired(id));
          }
          service.heartbeat(
              store.tx(() -> store.instance(id)),
              new HeartbeatRequest(
                  "test",
                  "test",
                  new HeartbeatRequestActivity(0, 0, 0, 0),
                  new HeartbeatRequestHealth(true)));
          assertEquals(
              historical,
              WorkspaceStore.instant(store.tx(() -> store.instance(id)), "last_activity_at"));
          service.tickTenant();
          assertEquals(DesiredState.DESIRED_STATE_STOPPED, desired(id));
        });
  }

  @Test
  void realHeartbeatCountsAndInteractionStillAdvanceActivity() throws Exception {
    clock.now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.MICROS);
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    TenantContext.run(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          markRunningIdle(node, id, clock.instant().minusSeconds(1801));
          service.heartbeat(
              store.tx(() -> store.instance(id)),
              new HeartbeatRequest(
                  "test",
                  "test",
                  new HeartbeatRequestActivity(1, null, 0, 0),
                  new HeartbeatRequestHealth(false)));
          assertEquals(
              clock.instant(),
              WorkspaceStore.instant(store.tx(() -> store.instance(id)), "last_activity_at"));
          clock.now = clock.now.plusSeconds(20);
          Instant interaction = clock.instant().minusSeconds(3);
          service.heartbeat(
              store.tx(() -> store.instance(id)),
              new HeartbeatRequest(
                  "test",
                  "test",
                  new HeartbeatRequestActivity(0, 0, null, 0)
                      .lastInteractionAt(interaction.atOffset(ZoneOffset.UTC)),
                  new HeartbeatRequestHealth(true)));
          assertEquals(
              interaction,
              WorkspaceStore.instant(store.tx(() -> store.instance(id)), "last_activity_at"));
          service.tickTenant();
          assertEquals(DesiredState.DESIRED_STATE_RUNNING, desired(id));
        });
  }

  private DesiredState desired(UUID id) {
    return WorkspaceService.spec(store.tx(() -> store.instance(id))).getDesired();
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void rollingWakeReportsCannotOutliveTheAbsoluteIdleCapButStillWakeLater(boolean pendingAtDeadline)
      throws Exception {
    clock.now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
    policy.idleMinutes(5).wakeOnSchedule(true);
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    TenantContext.run(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          Instant activity = clock.instant().minusSeconds(300);
          // Idle deadline: activity + 5 min + 4 min = 240 s after the loop starts.
          int[] reportTimes =
              pendingAtDeadline
                  ? new int[] {0, 40, 80, 120, 160, 200, 230, 240}
                  : new int[] {0, 30, 60, 90, 120, 150, 180, 210, 240};
          for (int seconds : reportTimes) {
            clock.now = activity.plusSeconds(300 + seconds);
            markRunningIdle(node, id, activity);
            service.wake(
                node,
                WakeSchedule.newBuilder()
                    .setInstanceId(id.toString())
                    .setNextWakeAt(NodeEnrollment.timestamp(clock.instant().plusSeconds(120)))
                    .build());
            service.tickTenant();
            assertEquals(DesiredState.DESIRED_STATE_RUNNING, desired(id));
          }
          // A trailing report is applied at 260 s; a 100 s alarm cannot stop and pre-warm safely.
          clock.now = activity.plusSeconds(560);
          markRunningIdle(node, id, activity);
          service.tickTenant();
          assertEquals(DesiredState.DESIRED_STATE_RUNNING, desired(id));
          long generation =
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getGeneration();
          // Even continually accepted near-term edits cannot move the activity + idle + 8 min cap.
          for (int seconds : new int[] {290, 320, 350, 380, 410, 440, 480}) {
            clock.now = activity.plusSeconds(300 + seconds);
            markRunningIdle(node, id, activity);
            // Every next report arrives before the previous alarm; only the final edit crosses
            // the cap. There is no expired-alarm gap that could authorize an earlier stop.
            Instant next =
                seconds == 480
                    ? clock.instant().plusSeconds(10)
                    : clock.instant().plusSeconds(Math.min(45, 480 - seconds));
            service.wake(
                node,
                WakeSchedule.newBuilder()
                    .setInstanceId(id.toString())
                    .setNextWakeAt(NodeEnrollment.timestamp(next))
                    .build());
            service.tickTenant();
            var state = store.tx(() -> store.instance(id));
            assertEquals(
                seconds < 480
                    ? DesiredState.DESIRED_STATE_RUNNING
                    : DesiredState.DESIRED_STATE_STOPPED,
                desired(id));
            assertEquals(
                seconds < 480 ? activity : clock.instant(),
                WorkspaceStore.instant(state, "last_activity_at"));
            assertEquals(
                generation + (seconds < 480 ? 0 : 1), WorkspaceService.spec(state).getGeneration());
          }
          Instant stoppedAt = clock.instant();
          assertEquals(false, store.tx(() -> store.instance(id)).get("wake_report_pending"));
          // The stop is not undone in the same loop, but the alarm is not lost either.
          assertEquals(List.of(stoppedAt.plusSeconds(30)), openWakeJobs(id));
          service.tickTenant();
          assertEquals(DesiredState.DESIRED_STATE_STOPPED, desired(id));
          clock.now = stoppedAt.plusSeconds(29);
          service.tickTenant();
          assertEquals(DesiredState.DESIRED_STATE_STOPPED, desired(id));
          clock.now = stoppedAt.plusSeconds(30);
          service.tickTenant();
          assertEquals(DesiredState.DESIRED_STATE_RUNNING, desired(id));
          assertEquals("wake", store.tx(() -> store.instance(id)).get("start_reason"));
        });
  }

  @Test
  void instancePageCountsFilteredRowsBeforeCursorAndStopsAtExactLimit() throws Exception {
    enrollment.join(joinRequest(token().token(), TestPki.key()));
    TenantContext.run(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          var queries = new WorkspaceQueries(service);
          var first = queries.instancePage(owner, null, null, 1, null);
          assertEquals(1L, first.getTotal());
          assertEquals(id, first.getItems().getFirst().getId());
          assertNull(first.getNextCursor());
          var past = queries.instancePage(owner, null, null, 1, id.toString());
          assertTrue(past.getItems().isEmpty());
          assertEquals(1L, past.getTotal());
          assertEquals(0L, queries.instancePage(UuidV7.next(), null, null, 1, null).getTotal());
        });
  }

  @Test
  void alarmJustAfterTheIdleDeadlineStillFiresOnTheRunningInstance() throws Exception {
    clock.now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
    policy.idleMinutes(5).wakeOnSchedule(true);
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    TenantContext.run(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          Instant activity = clock.instant().minusSeconds(301);
          // Review case: alarm A = last_activity + idle + 241 s, first idle loop at +1 s.
          Instant alarm = activity.plusSeconds(300 + 241);
          markRunningIdle(node, id, activity);
          service.wake(
              node,
              WakeSchedule.newBuilder()
                  .setInstanceId(id.toString())
                  .setNextWakeAt(NodeEnrollment.timestamp(alarm))
                  .build());
          for (int offset : new int[] {1, 121, 200, 240}) {
            clock.now = activity.plusSeconds(300 + offset);
            markRunningIdle(node, id, activity);
            service.tickTenant();
            assertEquals(DesiredState.DESIRED_STATE_RUNNING, desired(id), "at +" + offset);
          }
          // Its pre-warm (A - 2 min) was consumed while running; the alarm fires before stop.
          assertEquals(List.of(), openWakeJobs(id));
          clock.now = alarm;
          markRunningIdle(node, id, activity);
          service.tickTenant();
          assertEquals(DesiredState.DESIRED_STATE_STOPPED, desired(id));
          assertEquals(List.of(), openWakeJobs(id));
        });
  }

  @Test
  void alarmAdvancedAfterTheDeadlineFiresWithoutStoppingOrResettingActivity() throws Exception {
    clock.now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
    policy.idleMinutes(5).wakeOnSchedule(true);
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    TenantContext.run(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          Instant activity = clock.instant().minusSeconds(500);
          Instant originalAlarm = activity.plusSeconds(700);
          markRunningIdle(node, id, activity);
          service.wake(
              node,
              WakeSchedule.newBuilder()
                  .setInstanceId(id.toString())
                  .setNextWakeAt(NodeEnrollment.timestamp(originalAlarm))
                  .build());
          long generation =
              WorkspaceService.spec(store.tx(() -> store.instance(id))).getGeneration();
          // L+08:20 reports L+11:40; this known alarm keeps running past the L+09:00 deadline.
          for (int seconds : new int[] {500, 540}) {
            clock.now = activity.plusSeconds(seconds);
            markRunningIdle(node, id, activity);
            service.tickTenant();
            assertEquals(DesiredState.DESIRED_STATE_RUNNING, desired(id));
          }
          clock.now = activity.plusSeconds(541);
          Instant alarm = clock.instant().plusSeconds(10);
          service.wake(
              node,
              WakeSchedule.newBuilder()
                  .setInstanceId(id.toString())
                  .setNextWakeAt(NodeEnrollment.timestamp(alarm))
                  .build());
          var edited = store.tx(() -> store.instance(id));
          assertEquals(alarm, WorkspaceStore.instant(edited, "next_wake_at"));
          assertEquals(clock.instant(), WorkspaceStore.instant(edited, "wake_reported_at"));
          assertEquals(false, edited.get("wake_report_pending"));
          for (int seconds : new int[] {541, 550}) {
            clock.now = activity.plusSeconds(seconds);
            markRunningIdle(node, id, activity);
            service.tickTenant();
            var state = store.tx(() -> store.instance(id));
            assertEquals(DesiredState.DESIRED_STATE_RUNNING, desired(id));
            assertEquals(generation, WorkspaceService.spec(state).getGeneration());
            assertEquals(activity, WorkspaceStore.instant(state, "last_activity_at"));
            assertEquals(List.of(), openWakeJobs(id));
          }
          // It remains running through the alarm; afterward idle reclamation resumes normally.
          clock.now = alarm;
          markRunningIdle(node, id, activity);
          service.tickTenant();
          var stopped = store.tx(() -> store.instance(id));
          assertEquals(DesiredState.DESIRED_STATE_STOPPED, desired(id));
          assertEquals(generation + 1, WorkspaceService.spec(stopped).getGeneration());
          // Existing lifecycle changes stamp activity on stop; there was no intervening restart.
          assertEquals(clock.instant(), WorkspaceStore.instant(stopped, "last_activity_at"));
          assertEquals(List.of(), openWakeJobs(id));
        });
  }

  @Test
  void outOfRangeWakeReportsAndOldFinishedJobsAreDiscarded() throws Exception {
    clock.now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    TenantContext.run(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          markRunningIdle(node, id, clock.instant());
          for (Instant next :
              List.of(
                  clock.instant().minusSeconds(121),
                  clock.instant().plus(Duration.ofDays(400)).plusSeconds(1))) {
            service.wake(
                node,
                WakeSchedule.newBuilder()
                    .setInstanceId(id.toString())
                    .setNextWakeAt(NodeEnrollment.timestamp(next))
                    .build());
            var state = store.tx(() -> store.instance(id));
            assertNull(WorkspaceStore.instant(state, "next_wake_at"));
            assertNull(WorkspaceStore.instant(state, "wake_reported_at"));
            assertEquals(List.of(), openWakeJobs(id));
          }
          Instant now = clock.instant();
          UUID old =
              UuidV7.next(
                  Clock.fixed(now.minus(Duration.ofDays(1)).minusMillis(1), ZoneOffset.UTC));
          UUID recent = UuidV7.next(Clock.fixed(now.minusSeconds(3600), ZoneOffset.UTC));
          UUID open = UuidV7.next(Clock.fixed(now.minus(Duration.ofDays(2)), ZoneOffset.UTC));
          for (UUID job : List.of(old, recent, open))
            store.tx(
                () ->
                    store.jdbc.update(
                        "INSERT INTO workspace_job(id,tenant_id,instance_id,kind,due_at,done) VALUES(?,?,?,'wake',?,?)",
                        job,
                        tenant,
                        id,
                        WorkspaceStore.time(now.plus(Duration.ofDays(30))),
                        !job.equals(open)));
          service.tickTenant();
          assertEquals(
              Set.of(open, recent),
              Set.copyOf(
                  store.tx(
                      () ->
                          store.jdbc.queryForList(
                              "SELECT id FROM workspace_job WHERE tenant_id=? AND instance_id=? AND kind='wake'",
                              UUID.class,
                              tenant,
                              id))));
        });
  }

  @Test
  void wakeReportLimitSurvivesAnotherServiceInstanceAndAppliesTrailingCancellation()
      throws Exception {
    clock.now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    TenantContext.run(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          store.tx(
              () ->
                  store.jdbc.update(
                      "UPDATE instance SET node_id=? WHERE tenant_id=? AND id=?",
                      node,
                      tenant,
                      id));
          Instant reportedAt = clock.instant();
          Instant next = reportedAt.plusSeconds(3600);
          service.wake(
              node,
              WakeSchedule.newBuilder()
                  .setInstanceId(id.toString())
                  .setNextWakeAt(NodeEnrollment.timestamp(next))
                  .build());
          var another =
              new WorkspaceService(
                  store,
                  inputs,
                  service.templates,
                  null,
                  org.mockito.Mockito.mock(EventPublisher.class),
                  clock);
          clock.now = reportedAt.plusSeconds(29);
          another.wake(node, WakeSchedule.newBuilder().setInstanceId(id.toString()).build());
          var state = store.tx(() -> store.instance(id));
          assertEquals(
              next, auriga.workspace.persistence.WorkspaceStore.instant(state, "next_wake_at"));
          assertEquals(
              reportedAt,
              auriga.workspace.persistence.WorkspaceStore.instant(state, "wake_reported_at"));
          assertEquals(true, state.get("wake_report_pending"));
          clock.now = reportedAt.plusSeconds(30);
          service.tickTenant();
          assertNull(
              auriga.workspace.persistence.WorkspaceStore.instant(
                  store.tx(() -> store.instance(id)), "next_wake_at"));
          assertEquals(
              0,
              store.tx(
                  () ->
                      store.jdbc.queryForObject(
                          "SELECT count(*) FROM workspace_job WHERE tenant_id=? AND instance_id=? AND kind='wake' AND NOT done",
                          Integer.class,
                          tenant,
                          id)));
        });
  }

  @Test
  void duplicateAndForeignWakeReportsCannotCreateOrReplaceJobs() throws Exception {
    clock.now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
    var joined = enrollment.join(joinRequest(token().token(), TestPki.key()));
    UUID node = UUID.fromString(joined.getNodeId());
    TenantContext.run(
        tenant,
        () -> {
          UUID id = (UUID) service.open(owner).instance().get("id");
          store.tx(
              () ->
                  store.jdbc.update(
                      "UPDATE instance SET node_id=? WHERE tenant_id=? AND id=?",
                      node,
                      tenant,
                      id));
          Instant next = clock.instant().plusSeconds(120);
          WakeSchedule report =
              WakeSchedule.newBuilder()
                  .setInstanceId(id.toString())
                  .setNextWakeAt(NodeEnrollment.timestamp(next))
                  .build();
          service.wake(node, report);
          store.tx(
              () ->
                  store.jdbc.update(
                      "UPDATE workspace_job SET done=true WHERE tenant_id=? AND instance_id=? AND kind='wake'",
                      tenant,
                      id));
          clock.now = clock.now.plusSeconds(30);
          service.wake(node, report);
          service.wake(
              UUID.randomUUID(), WakeSchedule.newBuilder().setInstanceId(id.toString()).build());
          var state = store.tx(() -> store.instance(id));
          assertEquals(
              next, auriga.workspace.persistence.WorkspaceStore.instant(state, "next_wake_at"));
          assertEquals(false, state.get("wake_report_pending"));
          assertEquals(
              1,
              store.tx(
                  () ->
                      store.jdbc.queryForObject(
                          "SELECT count(*) FROM workspace_job WHERE tenant_id=? AND instance_id=? AND kind='wake'",
                          Integer.class,
                          tenant,
                          id)));
          assertEquals(
              0,
              store.tx(
                  () ->
                      store.jdbc.queryForObject(
                          "SELECT count(*) FROM workspace_job WHERE tenant_id=? AND instance_id=? AND kind='wake' AND NOT done",
                          Integer.class,
                          tenant,
                          id)));
        });
  }

  @Test
  void idempotentJoinTokenDoesNotMintAdditionalCredentials() {
    TenantContext.run(
        tenant,
        () -> {
          var first = service.joinToken(enrollment, "test", 5, owner, "same-key");
          var second = service.joinToken(enrollment, "test", 5, owner, "same-key");
          assertEquals(first.token(), second.token());
          assertEquals(
              "common.conflict",
              assertThrows(
                      AurigaException.class,
                      () -> service.joinToken(enrollment, "different", 5, owner, "same-key"))
                  .errorCode()
                  .code());
        });
  }

  @Test
  void fakeNodeJoinsReceivesSpecReportsStatusAndSecondSessionReplacesFirst() throws Exception {
    var serverKey = TestPki.key();
    var serverCert =
        TestPki.certificate(serverKey, caKey, ca.certificate(), clock.instant(), false);
    Path certificate = directory.resolve("server.pem"),
        privateKey = directory.resolve("server-key.pem");
    Files.write(certificate, ca.chain(serverCert));
    Files.writeString(privateKey, pemKey(serverKey));
    try (var server =
        new NodeGrpcServer(
            "127.0.0.1", 0, certificate.toFile(), privateKey.toFile(), enrollment, sessions)) {
      server.start();
      ManagedChannel joinChannel = channel(server.port(), null, null);
      try {
        var clientKey = TestPki.key();
        var request = joinRequest(token().token(), clientKey);
        var joined =
            NodeEnrollmentServiceGrpc.newBlockingStub(joinChannel)
                .withDeadlineAfter(5, TimeUnit.SECONDS)
                .join(request);
        assertEquals(
            Status.Code.UNAUTHENTICATED,
            assertThrows(
                    StatusRuntimeException.class,
                    () ->
                        NodeEnrollmentServiceGrpc.newBlockingStub(joinChannel)
                            .withDeadlineAfter(5, TimeUnit.SECONDS)
                            .join(request))
                .getStatus()
                .getCode());
        ManagedChannel nodeChannel =
            channel(server.port(), joined.getCertificateChain().toByteArray(), pemKey(clientKey));
        try {
          FakeNode first = new FakeNode();
          var stream = NodeControlServiceGrpc.newStub(nodeChannel).session(first);
          UUID node = UUID.fromString(joined.getNodeId());
          String keyId =
              HexFormat.of()
                  .formatHex(WorkspaceCrypto.hash(request.getSealingPublicKey().toByteArray()))
                  .substring(0, 16);
          Hello hello =
              Hello.newBuilder()
                  .setNodeId(joined.getNodeId())
                  .setProtocolVersion(1)
                  .setOs("linux")
                  .setArch("amd64")
                  .setSealingKeyId(keyId)
                  .addDrivers(RuntimeKind.RUNTIME_KIND_DOCKER)
                  .setCapacity(
                      Capacity.newBuilder()
                          .setCpuMillis(4000)
                          .setMemoryMb(4096)
                          .setDiskGb(20)
                          .setMaxInstances(2))
                  .build();
          stream.onNext(SessionRequest.newBuilder().setHello(hello).build());
          assertTrue(first.next().hasWelcome());
          stream.onNext(
              SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
          var opened = TenantContext.call(tenant, () -> service.open(owner));
          var apply = first.next();
          assertTrue(apply.hasApply());
          assertEquals(node, opened.instance().get("node_id"));
          var spec = apply.getApply().getSpec();
          stream.onNext(
              SessionRequest.newBuilder()
                  .setStatus(
                      InstanceStatus.newBuilder()
                          .setInstanceId(spec.getInstanceId())
                          .setObservedGeneration(spec.getGeneration())
                          .setPhase(InstancePhase.INSTANCE_PHASE_RUNNING)
                          .setReady(true))
                  .build());
          org.awaitility.Awaitility.await()
              .atMost(java.time.Duration.ofSeconds(5))
              .untilAsserted(
                  () ->
                      assertEquals(
                          true,
                          store.in(
                              tenant,
                              () ->
                                  store
                                      .instance(UUID.fromString(spec.getInstanceId()))
                                      .get("ready"))));
          // Subsequent request/response on the same serialized stream is the synchronization
          // barrier.
          FakeNode second = new FakeNode();
          var replacement = NodeControlServiceGrpc.newStub(nodeChannel).session(second);
          replacement.onNext(SessionRequest.newBuilder().setHello(hello).build());
          assertTrue(second.next().hasWelcome());
          assertEquals(Status.Code.ABORTED, first.error.get(5, TimeUnit.SECONDS).getCode());
          replacement.onNext(
              SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());
          assertTrue(second.next().hasApply());
          replacement.onCompleted();
          var renewed =
              NodeEnrollmentServiceGrpc.newBlockingStub(nodeChannel)
                  .withDeadlineAfter(5, TimeUnit.SECONDS)
                  .renewCertificate(
                      RenewCertificateRequest.newBuilder()
                          .setCsr(ByteString.copyFrom(TestPki.csr(clientKey)))
                          .build());
          assertFalse(renewed.getCertificateChain().isEmpty());
          assertEquals(
              joined.getNodeId(),
              enrollment
                  .identity(NodeCa.parse(renewed.getCertificateChain().toByteArray()))
                  .toString());
        } finally {
          nodeChannel.shutdownNow();
          assertTrue(nodeChannel.awaitTermination(5, TimeUnit.SECONDS));
        }
      } finally {
        joinChannel.shutdownNow();
        assertTrue(joinChannel.awaitTermination(5, TimeUnit.SECONDS));
      }
    }
  }

  @Test
  void helloLabelsPersistOnFirstHelloAndRespectAdminOverrides() throws Exception {
    var labeledTemplate =
        service.templates.all().getFirst().toBuilder().putLabels("template", "real-dsh").build();
    var labeledService =
        new WorkspaceService(
            store,
            inputs,
            new WorkspaceTemplates(List.of(labeledTemplate)),
            managedCrypto,
            new OutboxEventPublisher(
                store.jdbc,
                "workspace",
                "workspace",
                new EventSchemas(),
                WorkspaceService.JSON,
                clock,
                () -> {}),
            clock);
    var queries = new WorkspaceQueries(labeledService);
    var admin = new WorkspaceAdmin(labeledService, inputs);

    var request = joinRequest(token().token(), TestPki.key());
    var joined = enrollment.join(request);
    UUID node = UUID.fromString(joined.getNodeId());
    String keyId =
        HexFormat.of()
            .formatHex(WorkspaceCrypto.hash(request.getSealingPublicKey().toByteArray()))
            .substring(0, 16);
    var peer = NodeCa.parse(joined.getCertificateChain().toByteArray());
    var context = Context.current().withValue(NodeSessions.PEER, peer);

    Hello hello =
        Hello.newBuilder()
            .setNodeId(node.toString())
            .setProtocolVersion(1)
            .setOs("linux")
            .setArch("amd64")
            .addDrivers(RuntimeKind.RUNTIME_KIND_DOCKER)
            .setCapacity(
                Capacity.newBuilder()
                    .setCpuMillis(10000)
                    .setMemoryMb(8192)
                    .setDiskGb(100)
                    .setMaxInstances(2))
            .setSealingKeyId(keyId)
            .putLabels("template", "real-dsh")
            .putLabels("zone", "nas")
            .putLabels("auriga.reserved", "x")
            .putLabels("auriga.shared-dsh-runtime", SharedDshNodeRuntime.PREPARATION)
            .putLabels("bad key", "ignored")
            .putLabels("bad-val", "a/b")
            .build();

    var fake1 = new FakeNode();
    var stream1 = context.call(() -> sessions.session(fake1));
    stream1.onNext(SessionRequest.newBuilder().setHello(hello).build());
    assertTrue(fake1.next().hasWelcome());
    stream1.onCompleted();

    var view1 = TenantContext.call(tenant, () -> queries.node(node));
    assertEquals(Map.of("template", "real-dsh", "zone", "nas"), view1.getLabels());

    UUID instance =
        TenantContext.call(tenant, () -> (UUID) labeledService.open(owner).instance().get("id"));
    assertEquals(node, store.in(tenant, () -> store.instance(instance).get("node_id")));

    // Admin PATCH updates labels; subsequent reconnect Hello must not overwrite admin labels.
    TenantContext.call(
        tenant,
        () ->
            admin.node(
                node,
                new auriga.workspace.web.model.UpdateNodeRequest()
                    .labels(Map.of("template", "custom")),
                false));
    var fake2 = new FakeNode();
    var stream2 = context.call(() -> sessions.session(fake2));
    stream2.onNext(SessionRequest.newBuilder().setHello(hello).build());
    assertTrue(fake2.next().hasWelcome());
    stream2.onCompleted();
    assertEquals(
        Map.of("template", "custom"),
        TenantContext.call(tenant, () -> queries.node(node)).getLabels());

    // Admin PATCH clears labels to {}; subsequent reconnect Hello must still not overwrite them.
    TenantContext.call(
        tenant,
        () ->
            admin.node(
                node, new auriga.workspace.web.model.UpdateNodeRequest().labels(Map.of()), false));
    var fake3 = new FakeNode();
    var stream3 = context.call(() -> sessions.session(fake3));
    stream3.onNext(SessionRequest.newBuilder().setHello(hello).build());
    assertTrue(fake3.next().hasWelcome());
    stream3.onCompleted();
    assertEquals(Map.of(), TenantContext.call(tenant, () -> queries.node(node)).getLabels());

    // Labels pre-configured before a node's very first Hello must also be preserved.
    var preReq = joinRequest(token().token(), TestPki.key());
    var preJoined = enrollment.join(preReq);
    UUID preNode = UUID.fromString(preJoined.getNodeId());
    TenantContext.call(
        tenant,
        () ->
            admin.node(
                preNode,
                new auriga.workspace.web.model.UpdateNodeRequest().labels(Map.of("env", "pre")),
                false));
    var preCtx =
        Context.current()
            .withValue(
                NodeSessions.PEER, NodeCa.parse(preJoined.getCertificateChain().toByteArray()));
    var preFake = new FakeNode();
    var preStream = preCtx.call(() -> sessions.session(preFake));
    preStream.onNext(
        SessionRequest.newBuilder()
            .setHello(
                hello.toBuilder()
                    .setNodeId(preNode.toString())
                    .setSealingKeyId(
                        HexFormat.of()
                            .formatHex(
                                WorkspaceCrypto.hash(preReq.getSealingPublicKey().toByteArray()))
                            .substring(0, 16)))
            .build());
    assertTrue(preFake.next().hasWelcome());
    preStream.onCompleted();
    assertEquals(
        Map.of("env", "pre"), TenantContext.call(tenant, () -> queries.node(preNode)).getLabels());
  }

  @Test
  void nodeClockSkewUsesHelloTimeAndDoesNotDriftWithUsageHeartbeats() throws Exception {
    clock.now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
    var queries = new WorkspaceQueries(service);

    var request = joinRequest(token().token(), TestPki.key());
    var joined = enrollment.join(request);
    UUID node = UUID.fromString(joined.getNodeId());
    String keyId =
        HexFormat.of()
            .formatHex(WorkspaceCrypto.hash(request.getSealingPublicKey().toByteArray()))
            .substring(0, 16);
    var context =
        Context.current()
            .withValue(NodeSessions.PEER, NodeCa.parse(joined.getCertificateChain().toByteArray()));
    var fake = new FakeNode();
    var stream = context.call(() -> sessions.session(fake));

    Instant nodeClockAtHello = clock.now.plusMillis(250);
    stream.onNext(
        SessionRequest.newBuilder()
            .setHello(
                Hello.newBuilder()
                    .setNodeId(node.toString())
                    .setProtocolVersion(1)
                    .setOs("linux")
                    .setArch("amd64")
                    .addDrivers(RuntimeKind.RUNTIME_KIND_DOCKER)
                    .setCapacity(
                        Capacity.newBuilder().setCpuMillis(4000).setMemoryMb(4096).setDiskGb(40))
                    .setSealingKeyId(keyId)
                    .setNodeTime(NodeEnrollment.timestamp(nodeClockAtHello)))
            .build());
    assertTrue(fake.next().hasWelcome());
    stream.onNext(SessionRequest.newBuilder().setInventory(Inventory.getDefaultInstance()).build());

    var initial = TenantContext.call(tenant, () -> queries.node(node));
    assertEquals(250, initial.getClockSkewMs());

    // Advance server clock by +60s and send a Usage heartbeat that refreshes last_seen_at.
    clock.now = clock.now.plusSeconds(60);
    stream.onNext(SessionRequest.newBuilder().setUsage(NodeUsage.getDefaultInstance()).build());
    var after60s = TenantContext.call(tenant, () -> queries.node(node));
    assertEquals(clock.now.toString(), after60s.getLastSeenAt().toInstant().toString());
    assertEquals(250, after60s.getClockSkewMs());

    // Advance another +240s (+300s total) and send another Usage heartbeat.
    clock.now = clock.now.plusSeconds(240);
    stream.onNext(SessionRequest.newBuilder().setUsage(NodeUsage.getDefaultInstance()).build());
    var after300s = TenantContext.call(tenant, () -> queries.node(node));
    assertEquals(clock.now.toString(), after300s.getLastSeenAt().toInstant().toString());
    assertEquals(250, after300s.getClockSkewMs());
    stream.onCompleted();

    // Legacy rows without hello_at fall back to last_seen_at without failing.
    TenantContext.run(
        tenant,
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "UPDATE node SET hello_at=NULL WHERE tenant_id=? AND id=?", tenant, node)));
    var legacy = TenantContext.call(tenant, () -> queries.node(node));
    assertEquals(
        (int) (nodeClockAtHello.toEpochMilli() - clock.now.toEpochMilli()),
        legacy.getClockSkewMs());
  }

  @Test
  void revokedNodeCannotRenew() throws Exception {
    var key = TestPki.key();
    var joined = enrollment.join(joinRequest(token().token(), key));
    UUID node = UUID.fromString(joined.getNodeId());
    var leaf = NodeCa.parse(joined.getCertificateChain().toByteArray());
    TenantContext.run(
        tenant,
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "UPDATE node SET revoked=true WHERE tenant_id=? AND id=?", tenant, node)));
    assertEquals(
        "common.unauthenticated",
        assertThrows(AurigaException.class, () -> enrollment.identity(leaf)).errorCode().code());
  }

  ManagedChannel channel(int port, byte[] certificate, String key) throws Exception {
    var ssl = GrpcSslContexts.forClient().trustManager(new ByteArrayInputStream(ca.bundle()));
    if (certificate != null)
      ssl.keyManager(
          new ByteArrayInputStream(certificate),
          new ByteArrayInputStream(key.getBytes(java.nio.charset.StandardCharsets.US_ASCII)));
    return NettyChannelBuilder.forAddress("127.0.0.1", port).sslContext(ssl.build()).build();
  }

  static String pemKey(KeyPair key) {
    return "-----BEGIN PRIVATE KEY-----\n" // gitleaks:allow
        + Base64.getMimeEncoder(64, new byte[] {10}).encodeToString(key.getPrivate().getEncoded())
        + "\n-----END PRIVATE KEY-----\n";
  }

  static final class FakeNode implements StreamObserver<SessionResponse> {
    final BlockingQueue<SessionResponse> responses = new LinkedBlockingQueue<>();
    final CompletableFuture<Status> error = new CompletableFuture<>();

    public void onNext(SessionResponse response) {
      responses.add(response);
    }

    public void onError(Throwable error) {
      this.error.complete(Status.fromThrowable(error));
    }

    public void onCompleted() {}

    SessionResponse next() throws Exception {
      var response = responses.poll(5, TimeUnit.SECONDS);
      assertNotNull(response);
      return response;
    }
  }

  static final class MutableClock extends Clock {
    Instant now = Instant.now();

    public ZoneId getZone() {
      return ZoneOffset.UTC;
    }

    public Clock withZone(ZoneId zone) {
      return this;
    }

    public Instant instant() {
      return now;
    }
  }
}
