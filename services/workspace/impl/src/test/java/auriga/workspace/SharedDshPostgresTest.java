package auriga.workspace;

import static org.junit.jupiter.api.Assertions.*;

import auriga.common.context.TenantContext;
import auriga.common.persistence.*;
import auriga.contracts.node.v1.*;
import auriga.testsupport.PostgresExtension;
import auriga.workspace.api.SharedDshAuthority;
import auriga.workspace.app.SharedDshNodeRuntime;
import auriga.workspace.app.SharedDshPlacements;
import auriga.workspace.app.SharedDshResourceMarketQueries;
import java.time.*;
import java.util.*;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.jdbc.core.JdbcTemplate;

/** Real temporary PostgreSQL, non-owner RLS role; external IAM/E/R ports use controlled doubles. */
@ExtendWith(PostgresExtension.class)
class SharedDshPostgresTest {
  static auriga.workspace.persistence.WorkspaceStore store;
  UUID tenant = UUID.randomUUID(), session = UUID.randomUUID(), actor = UUID.randomUUID();
  long seconds = 1000;
  boolean authorityAvailable = true, probe = true, expiredResources = false;
  boolean browserPrincipalPresent = true;
  final Set<UUID> servedPages = new HashSet<>();
  final Set<UUID> disabled = new HashSet<>();
  final Set<UUID> expiredSessions = new HashSet<>();
  final Map<UUID, String> digests = new HashMap<>();
  final Map<String, String> resourceViewIds = new HashMap<>();
  final Clock clock =
      new Clock() {
        public ZoneId getZone() {
          return ZoneOffset.UTC;
        }

        public Clock withZone(ZoneId zone) {
          return this;
        }

        public Instant instant() {
          return Instant.ofEpochSecond(seconds);
        }
      };
  final SharedDshAuthority.Inputs inputs =
      new SharedDshAuthority.Inputs() {
        public void requireMember(UUID t, UUID m) {
          if (disabled.contains(m))
            throw new auriga.common.error.AurigaException(
                auriga.common.error.CommonErrors.FORBIDDEN);
          if (!authorityAvailable) throw new IllegalStateException("authority unavailable");
        }

        public void requireSession(UUID t, UUID m, UUID s) {
          requireMember(t, m);
          if (expiredSessions.contains(s))
            throw new auriga.common.error.AurigaException(
                auriga.common.error.CommonErrors.UNAUTHENTICATED);
        }

        public String authorizationSetDigest(UUID t, UUID m) {
          return digests.getOrDefault(m, "sha256:" + "a".repeat(64));
        }

        public SharedDshResourceView resourceView(SharedDshBinding b) {
          return SharedDshResourceView.newBuilder()
              .setSchemaVersion(1)
              .setBinding(b)
              .setViewId(resourceViewIds.getOrDefault(b.getPlacementId(), b.getPlacementId()))
              .setAuthorizationSetDigest(
                  authorizationSetDigest(
                      UUID.fromString(b.getTenantId()), UUID.fromString(b.getMemberId())))
              .setSource("platform")
              .addAllResources(
                  expiredResources
                      ? List.of(
                          SharedDshResource.newBuilder()
                              .setResourceId(UUID.randomUUID().toString())
                              .setDigest("sha256:" + "d".repeat(64))
                              .setLeaseId(UUID.randomUUID().toString())
                              .setExpiresAt(seconds - 1)
                              .build())
                      : List.of())
              .build();
        }

        public void requirePlacementWrite(UUID t, UUID a, UUID s, long now) {
          if (!browserPrincipalPresent)
            throw new auriga.common.error.AurigaException(
                auriga.common.error.CommonErrors.UNAUTHENTICATED);
          requireMember(t, a);
        }
      };
  SharedDshPlacements service;

  @BeforeAll
  static void database() {
    var roles =
        PostgresExtension.serviceRoles(
            SharedDshPostgresTest.class, "workspace_owner", "workspace_app", "workspace");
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
        new auriga.workspace.persistence.WorkspaceStore(
            new JdbcTemplate(roles.runtime().dataSource()),
            new TenantTransactionManager(roles.runtime().dataSource()));
  }

  @BeforeEach
  void setup() {
    service =
        new SharedDshPlacements(
            store,
            inputs,
            new SharedDshPlacements.EntryProbe() {
              public boolean ready(SharedDshBinding binding) {
                return probe;
              }

              public boolean servedMemberPage(UUID ticket) {
                return servedPages.contains(ticket);
              }
            },
            clock);
  }

  @Test
  void headquartersHasOneDedicatedPlacementAndSeparatesTheBrowserFromTheRuntime() {
    var platform = org.mockito.Mockito.mock(auriga.iam.api.PlatformSystemAgents.class);
    UUID subject = UUID.randomUUID(), runtime = UUID.randomUUID(), handle = UUID.randomUUID();
    var state =
        new java.util.concurrent.atomic.AtomicReference<>(
            new auriga.iam.api.PlatformSystemAgents.Agent(
                subject, "headquarters", runtime, null, null));
    org.mockito.Mockito.when(platform.ensureHeadquarters()).thenAnswer(call -> state.get());
    org.mockito.Mockito.when(platform.find(subject)).thenAnswer(call -> state.get());
    org.mockito.Mockito.when(
            platform.bindHeadquarters(
                org.mockito.Mockito.eq(subject),
                org.mockito.Mockito.any(),
                org.mockito.Mockito.any()))
        .thenAnswer(
            call -> {
              var bound =
                  new auriga.iam.api.PlatformSystemAgents.Agent(
                      subject, "headquarters", runtime, call.getArgument(1), call.getArgument(2));
              state.set(bound);
              return bound;
            });
    org.mockito.Mockito.when(platform.openHeadquarters(subject)).thenReturn(handle);
    org.mockito.Mockito.when(platform.resolveHeadquartersOperator(subject, handle))
        .thenReturn(runtime);
    org.mockito.Mockito.when(platform.resolveHeadquartersOperator(subject, runtime))
        .thenThrow(
            new auriga.common.error.AurigaException(auriga.common.error.CommonErrors.FORBIDDEN));
    var headquarters = new SharedDshPlacements(store, inputs, binding -> true, clock, platform);
    var nodeRuntime = new SharedDshNodeRuntime(store, headquarters);
    var node = UUID.randomUUID();
    disabled.add(subject); // The system subject has no member authorization.
    TenantContext.run(
        tenant,
        () -> {
          var first = headquarters.headquarters();
          assertEquals(first, headquarters.headquarters());
          var binding = first.binding();
          assertEquals(DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED, binding.getMode());
          assertEquals(subject.toString(), binding.getMemberId());
          assertThrows(auriga.common.error.AurigaException.class, headquarters::openHeadquarters);
          store.tx(
              () -> {
                store.jdbc.update(
                    """
                    INSERT INTO node(id,tenant_id,name,hostname,os,arch,agent_version,sealing_key,
                      certificate_serial,certificate_expires_at,joined_at)
                    VALUES(?,?,'system-test','example.com','linux','amd64','test',?,
                      'system-network-node',now()+interval '1 day',now())
                    """,
                    node,
                    tenant,
                    new byte[32]);
                store.jdbc.update(
                    "INSERT INTO shared_dsh_pool_node(tenant_id,pool_id,node_id) VALUES(?,?,?)",
                    tenant,
                    state.get().instance(),
                    node);
                return null;
              });
          assertEquals(
              auriga.common.error.CommonErrors.UNAVAILABLE,
              assertThrows(
                      auriga.common.error.AurigaException.class,
                      () -> store.tx(() -> nodeRuntime.reserveSystemNetworkAddress(node, binding)))
                  .errorCode());
          org.mockito.Mockito.verify(platform, org.mockito.Mockito.never())
              .reserveNetworkAddress(binding);
          store.tx(
              () -> {
                store.jdbc.update(
                    "UPDATE shared_dsh_pool SET state='ready' WHERE tenant_id=? AND id=?",
                    tenant,
                    state.get().instance());
                store.jdbc.update(
                    "UPDATE shared_dsh_placement SET state='ready' WHERE tenant_id=? AND id=?",
                    tenant,
                    state.get().placement());
                return null;
              });
          assertEquals(handle, headquarters.openHeadquarters().operatorHandle());
          var address =
              new auriga.iam.api.PlatformSystemAgents.NetworkAddress("1", "17", "headquarters");
          org.mockito.Mockito.when(platform.reserveNetworkAddress(binding)).thenReturn(address);
          assertEquals(
              address, store.tx(() -> nodeRuntime.reserveSystemNetworkAddress(node, binding)));
          assertEquals(
              runtime,
              headquarters.resolveEntry(subject, state.get().placement(), handle).runtimeSession());
          assertThrows(
              auriga.common.error.AurigaException.class,
              () -> headquarters.resolveEntry(subject, state.get().placement(), runtime));
          assertThrows(
              auriga.common.error.AurigaException.class,
              () -> headquarters.resolve(subject, state.get().placement(), handle));
          var placement = state.get().placement();
          assertEquals(
              binding, headquarters.resolveNetwork(subject, placement, runtime, node).binding());
          assertNull(headquarters.resolveNetwork(subject, placement, runtime, UUID.randomUUID()));
          // Force revoke without changing the placement epoch or revision.
          store.tx(
              () ->
                  store.jdbc.update(
                      "UPDATE node SET revoked=true WHERE tenant_id=? AND id=?", tenant, node));
          assertNull(headquarters.resolveNetwork(subject, placement, runtime, node));
          assertThrows(
              auriga.common.error.AurigaException.class,
              () ->
                  store.tx(
                      () -> nodeRuntime.acquireSystemNetworkLease(node, binding, Map.of(), "")));
          // Restore node validity but withdraw pool ownership. Neither condition alone is enough.
          store.tx(
              () -> {
                store.jdbc.update(
                    "UPDATE node SET revoked=false WHERE tenant_id=? AND id=?", tenant, node);
                store.jdbc.update(
                    "DELETE FROM shared_dsh_pool_node WHERE tenant_id=? AND node_id=?",
                    tenant,
                    node);
                return null;
              });
          assertNull(headquarters.resolveNetwork(subject, placement, runtime, node));
          assertThrows(
              auriga.common.error.AurigaException.class,
              () ->
                  store.tx(
                      () -> nodeRuntime.acquireSystemNetworkLease(node, binding, Map.of(), "")));
        });
  }

  record AdmissionFixture(
      UUID node,
      UUID holder,
      auriga.workspace.persistence.NodeSessionLease lease,
      SharedDshSessionBinding binding) {}

  SharedDshSessionBinding admissionBinding(UUID member) {
    var current = run(() -> service.current(member, session));
    var b = current.binding();
    return run(
        () ->
            service.register(
                SharedDshSessionBinding.newBuilder()
                    .setTenantId(b.getTenantId())
                    .setMemberId(b.getMemberId())
                    .setPlacementId(b.getPlacementId())
                    .setPhysicalInstanceId(b.getPhysicalInstanceId())
                    .setMode(b.getMode())
                    .setEpoch(b.getEpoch())
                    .setRevision(b.getRevision())
                    .setAuthGeneration(current.authGeneration())
                    .setSessionId(UuidV7.next().toString())
                    .setPlatformSessionId(session.toString())
                    .build(),
                ""));
  }

  AdmissionFixture admissionFixture() {
    var p = preparedResourceMarket(false);
    UUID holder = UuidV7.next();
    var lease = new auriga.workspace.persistence.NodeSessionLease(store, tenant, p.node(), holder);
    lease.acquire();
    return new AdmissionFixture(p.node(), holder, lease, admissionBinding(p.member()));
  }

  SharedDshPoolMemorySample admissionSample(SharedDshSessionBinding b) {
    return SharedDshPoolMemorySample.newBuilder()
        .setSchemaVersion(1)
        .setTenantId(tenant.toString())
        .setPhysicalInstanceId(b.getPhysicalInstanceId())
        .setObservedGeneration(1)
        .setObservedAt(seconds)
        .setValidUntil(seconds + 30)
        .setMemoryUsedBytes(79)
        .setMemoryLimitBytes(100)
        .build();
  }

  void admissionMemory(AdmissionFixture f, SharedDshPoolMemorySample sample) {
    f.lease()
        .guard(
            () -> {
              service.memory(f.node(), f.holder(), 0, sample);
              return null;
            });
  }

  void admissionBegin(AdmissionFixture f, SharedDshSessionBinding b, String task) {
    f.lease()
        .guard(
            () -> {
              service.admit(f.node(), f.holder(), b, task);
              return null;
            });
  }

  void admissionEnd(AdmissionFixture f, SharedDshSessionBinding b, String task) {
    f.lease()
        .guard(
            () -> {
              service.release(f.node(), b, task);
              return null;
            });
  }

  @Test
  void taskAdmissionRequiresFreshOwnerMemoryAndRejectsRollbackAcrossReconnects() {
    var f = admissionFixture();
    try {
      String task = UuidV7.next().toString();
      assertThrows(
          auriga.common.error.AurigaException.class, () -> admissionBegin(f, f.binding(), task));
      var good = admissionSample(f.binding());
      admissionMemory(f, good);
      admissionBegin(f, f.binding(), task);
      admissionEnd(f, f.binding(), task);
      admissionMemory(f, good.toBuilder().setObservedGeneration(2).build());
      assertEquals(
          "common.conflict",
          assertThrows(auriga.common.error.AurigaException.class, () -> admissionMemory(f, good))
              .errorCode()
              .code());
      f.lease().release();
      UUID holder = UuidV7.next();
      var lease =
          new auriga.workspace.persistence.NodeSessionLease(store, tenant, f.node(), holder);
      lease.acquire();
      var reconnected = new AdmissionFixture(f.node(), holder, lease, f.binding());
      try {
        assertThrows(
            auriga.common.error.AurigaException.class,
            () -> admissionBegin(f, f.binding(), UuidV7.next().toString()));
        assertEquals(
            "common.unavailable",
            assertThrows(
                    auriga.common.error.AurigaException.class,
                    () -> admissionBegin(reconnected, f.binding(), UuidV7.next().toString()))
                .errorCode()
                .code());
        admissionMemory(reconnected, good.toBuilder().setObservedGeneration(2).build());
        seconds += 30;
        assertEquals(
            "common.unavailable",
            assertThrows(
                    auriga.common.error.AurigaException.class,
                    () -> admissionBegin(reconnected, f.binding(), UuidV7.next().toString()))
                .errorCode()
                .code());
        admissionMemory(
            reconnected,
            admissionSample(f.binding()).toBuilder()
                .setObservedGeneration(2)
                .setMemoryUsedBytes(80)
                .build());
        assertEquals(
            "common.conflict",
            assertThrows(
                    auriga.common.error.AurigaException.class,
                    () -> admissionBegin(reconnected, f.binding(), UuidV7.next().toString()))
                .errorCode()
                .code());
      } finally {
        lease.release();
      }
    } finally {
      f.lease().release();
    }
  }

  @Test
  void taskAdmissionReleaseFencesAbsentTasksAndOldCompletionCannotReleaseANewTask() {
    var f = admissionFixture();
    try {
      admissionMemory(f, admissionSample(f.binding()));
      String old = UuidV7.next().toString();
      admissionEnd(f, f.binding(), old);
      assertEquals(
          "common.conflict",
          assertThrows(
                  auriga.common.error.AurigaException.class,
                  () -> admissionBegin(f, f.binding(), old))
              .errorCode()
              .code());
      String next = UuidV7.next().toString();
      admissionBegin(f, f.binding(), next);
      admissionBegin(f, f.binding(), next);
      var wrong = f.binding().toBuilder().setSessionId(UuidV7.next().toString()).build();
      assertEquals(
          "common.not_found",
          assertThrows(
                  auriga.common.error.AurigaException.class, () -> admissionEnd(f, wrong, next))
              .errorCode()
              .code());
      admissionEnd(f, f.binding(), old);
      run(
          () ->
              store.tx(
                  () -> {
                    assertEquals(
                        UUID.fromString(next),
                        store.jdbc.queryForObject(
                            "SELECT task_id FROM shared_dsh_active WHERE tenant_id=? AND member_id=?",
                            UUID.class,
                            tenant,
                            UUID.fromString(f.binding().getMemberId())));
                    return null;
                  }));
      disabled.add(UUID.fromString(f.binding().getMemberId()));
      admissionEnd(f, f.binding(), next);
      admissionEnd(f, f.binding(), next);
      run(
          () ->
              store.tx(
                  () -> {
                    assertEquals(
                        0,
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM shared_dsh_active WHERE tenant_id=?",
                            Integer.class,
                            tenant));
                    return null;
                  }));
    } finally {
      f.lease().release();
    }
  }

  @Test
  void taskAdmissionConcurrentFiveMembersReserveExactlyFourAndOnePerMember() throws Exception {
    var f = admissionFixture();
    try {
      admissionMemory(f, admissionSample(f.binding()));
      var bindings = new ArrayList<SharedDshSessionBinding>();
      bindings.add(f.binding());
      for (int i = 0; i < 4; i++) {
        UUID member = UuidV7.next();
        ready(member);
        bindings.add(admissionBinding(member));
      }
      var start = new java.util.concurrent.CountDownLatch(1);
      int accepted = 0;
      try (var workers = java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor()) {
        var pending = new ArrayList<java.util.concurrent.Future<Boolean>>();
        for (var binding : bindings)
          pending.add(
              workers.submit(
                  () -> {
                    assertTrue(start.await(15, java.util.concurrent.TimeUnit.SECONDS));
                    try {
                      admissionBegin(f, binding, UuidV7.next().toString());
                      return true;
                    } catch (auriga.common.error.AurigaException error) {
                      assertEquals("common.conflict", error.errorCode().code());
                      return false;
                    }
                  }));
        start.countDown();
        for (var pendingTask : pending)
          if (pendingTask.get(15, java.util.concurrent.TimeUnit.SECONDS)) accepted++;
      }
      assertEquals(4, accepted);
      run(
          () ->
              store.tx(
                  () -> {
                    assertEquals(
                        4,
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM shared_dsh_active WHERE tenant_id=?",
                            Integer.class,
                            tenant));
                    return null;
                  }));
      assertEquals(
          "common.conflict",
          assertThrows(
                  auriga.common.error.AurigaException.class,
                  () -> admissionBegin(f, f.binding(), UuidV7.next().toString()))
              .errorCode()
              .code());
    } finally {
      f.lease().release();
    }
  }

  @Test
  void taskAdmissionReleaseOfAnotherAbsentBindingDoesNotPoisonCurrentTask() {
    var f = admissionFixture();
    try {
      admissionMemory(f, admissionSample(f.binding()));
      String task = UuidV7.next().toString();
      var other = f.binding().toBuilder().setPlatformSessionId(UuidV7.next().toString()).build();
      admissionEnd(f, other, task);
      admissionBegin(f, f.binding(), task);
      admissionEnd(f, f.binding(), task);
      run(
          () ->
              store.tx(
                  () -> {
                    assertEquals(
                        2,
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM shared_dsh_task_end WHERE tenant_id=?",
                            Integer.class,
                            tenant));
                    return null;
                  }));
      TenantContext.run(
          UUID.randomUUID(),
          () ->
              store.tx(
                  () -> {
                    assertEquals(
                        0,
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM shared_dsh_task_end", Integer.class));
                    return null;
                  }));
    } finally {
      f.lease().release();
    }
  }

  <T> T run(java.util.function.Supplier<T> work) {
    return TenantContext.call(tenant, work::get);
  }

  SharedDshAuthority.Placement allocate(UUID member) {
    return run(() -> service.allocate(member, session));
  }

  SharedDshAuthority.Placement ready(UUID member) {
    var p = allocate(member);
    var i =
        auriga.workspace.domain.SharedDshPolicy.intent(
            p.binding().getPlacementId(), p.binding(), "prepare-empty");
    assertTrue(run(() -> service.confirmInitial(ack(i).setWorkspaceEmpty(true).build())));
    return run(
        () -> service.resolve(member, UUID.fromString(p.binding().getPlacementId()), session));
  }

  SharedDshRuntimeReceipt.Builder ack(SharedDshRuntimeIntent i) {
    return SharedDshRuntimeReceipt.newBuilder()
        .setSchemaVersion(1)
        .setOperationId(i.getOperationId())
        .setBinding(i.getBinding())
        .setReceiptId(UUID.randomUUID().toString())
        .setAction(i.getAction())
        .setOutcome("confirmed")
        .setObservedAt(seconds);
  }

  record ResourceMarketFixture(
      UUID member, UUID node, SharedDshResourceView view, SharedDshResourceReport report) {}

  ResourceMarketFixture preparedResourceMarket(boolean dedicated) {
    UUID member = UUID.randomUUID(), node = UUID.randomUUID();
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "INSERT INTO node(id,tenant_id,name,hostname,os,arch,agent_version,sealing_key,certificate_serial,certificate_expires_at,joined_at) VALUES(?,?,'test','example.com','linux','amd64','test',?,'market-node',now()+interval '1 day',now())",
                        node,
                        tenant,
                        new byte[32])));
    var pending = allocate(member);
    var runtime = new SharedDshNodeRuntime(store, service);
    var sent =
        run(
            () ->
                store.tx(
                    () -> {
                      store.lock();
                      return runtime.pending(node, null).deliveries().stream()
                          .filter(d -> d.intent().getBinding().equals(pending.binding()))
                          .findFirst()
                          .orElseThrow();
                    }));
    assertTrue(
        run(
            () ->
                store.tx(
                    () -> {
                      store.lock();
                      return runtime.receipt(
                          node, sent, ack(sent.intent()).setWorkspaceEmpty(true).build());
                    })));
    final SharedDshBinding binding;
    if (dedicated) {
      finish(change(member, "dedicated", "resource-market-dedicated"));
      binding = run(() -> service.current(member, session)).binding();
      // The existing switch fixture acknowledges target preparation; its authenticated node
      // relation is real fixture data, never a matcher standing in for the market JOIN.
      run(
          () ->
              store.tx(
                  () ->
                      store.jdbc.update(
                          "INSERT INTO shared_dsh_pool_node(tenant_id,pool_id,node_id) VALUES(?,?,?)",
                          tenant,
                          UUID.fromString(binding.getPhysicalInstanceId()),
                          node)));
    } else binding = pending.binding();
    var view = run(() -> service.resourceView(binding));
    var report = resourceMarketReport(view);
    assertTrue(run(() -> resourceMarketQueries().report(view)).isEmpty());
    run(
        () ->
            store.tx(
                () -> {
                  store.lock();
                  runtime.resourceReport(node, report);
                  return null;
                }));
    return new ResourceMarketFixture(member, node, view, report);
  }

  SharedDshResourceMarketQueries resourceMarketQueries() {
    var entry = new auriga.workspace.app.SharedDshEntryTransportFixture(store, clock, tenant);
    entry.responseStatus = () -> probe ? 200 : 503;
    return new SharedDshResourceMarketQueries(store, service, entry.transport, clock);
  }

  SharedDshResourceReport resourceMarketReport(SharedDshResourceView view) {
    return SharedDshResourceReport.newBuilder()
        .setSchemaVersion(1)
        .setBinding(view.getBinding())
        .setViewId(view.getViewId())
        .setStatus("ready")
        .setReason("verified")
        .setObservedAt(seconds)
        .build();
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void resourceMarketReadsOnlyTheExactCurrentViewForItsPreparedNodeAndMember(boolean dedicated) {
    var f = preparedResourceMarket(dedicated);
    var queries = resourceMarketQueries();
    UUID placement = UUID.fromString(f.view().getBinding().getPlacementId());
    assertEquals(f.view().getBinding(), run(() -> queries.resolve(f.member(), placement, session)));
    assertEquals(Optional.of(f.report()), run(() -> queries.report(f.view())));
    resourceViewIds.put(placement.toString(), UUID.randomUUID().toString());
    var view = run(() -> service.resourceView(f.view().getBinding()));
    assertNotEquals(f.view().getViewId(), view.getViewId());
    assertTrue(run(() -> queries.report(f.view())).isEmpty());
    assertTrue(run(() -> queries.report(view)).isEmpty());
    var report = resourceMarketReport(view);
    run(() -> service.reportResource(report));
    assertEquals(Optional.of(report), run(() -> queries.report(view)));
    assertTrue(run(() -> queries.report(f.view())).isEmpty());
    var differentPayload =
        view.toBuilder().setAuthorizationSetDigest("sha256:" + "b".repeat(64)).build();
    assertTrue(run(() -> queries.report(differentPayload)).isEmpty());
    UUID other = UUID.randomUUID();
    ready(other);
    assertThrows(
        auriga.common.error.AurigaException.class,
        () -> run(() -> queries.resolve(other, placement, session)));
    var otherMember =
        view.toBuilder()
            .setBinding(view.getBinding().toBuilder().setMemberId(other.toString()))
            .build();
    assertTrue(run(() -> queries.report(otherMember)).isEmpty());
    probe = false;
    assertTrue(run(() -> queries.report(view)).isEmpty());
    probe = true;
    assertEquals(Optional.of(report), run(() -> queries.report(view)));
    assertEquals(
        1,
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.update(
                            "DELETE FROM shared_dsh_pool_node WHERE tenant_id=? AND pool_id=? AND node_id=?",
                            tenant,
                            UUID.fromString(view.getBinding().getPhysicalInstanceId()),
                            f.node()))));
    // Placement and receipt remain ready; losing the prepared-node relation alone denies applied.
    assertEquals(f.view().getBinding(), run(() -> queries.resolve(f.member(), placement, session)));
    assertTrue(run(() -> queries.report(view)).isEmpty());
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void resourceMarketRejectsDurableOldEpochReceiptsAndRevokedNodesInRealPostgres(
      boolean dedicated) {
    var f = preparedResourceMarket(dedicated);
    var queries = resourceMarketQueries();
    var oldBinding = f.view().getBinding();
    UUID placement = UUID.fromString(oldBinding.getPlacementId());
    assertEquals(Optional.of(f.report()), run(() -> queries.report(f.view())));
    revokeMember(f.member(), "logout");
    var current = run(() -> queries.resolve(f.member(), placement, session));
    assertTrue(current.getEpoch() > oldBinding.getEpoch());
    // The old ready receipt is still durable, so the current binding comparison must reject it.
    assertArrayEquals(
        f.report().toByteArray(),
        run(
            () ->
                store.tx(
                    () ->
                        (byte[])
                            store
                                .one(
                                    "SELECT report FROM shared_dsh_resource_view WHERE tenant_id=? AND placement_id=?",
                                    tenant,
                                    placement)
                                .get("report"))));
    assertTrue(run(() -> queries.report(f.view())).isEmpty());
    var view = run(() -> service.resourceView(current));
    assertTrue(run(() -> queries.report(view)).isEmpty());
    var report = resourceMarketReport(view);
    run(() -> service.reportResource(report));
    assertEquals(Optional.of(report), run(() -> queries.report(view)));
    assertTrue(run(() -> queries.report(f.view())).isEmpty());
    assertEquals(
        1,
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.update(
                            "UPDATE node SET revoked=true,schedulable=false WHERE tenant_id=? AND id=?",
                            tenant,
                            f.node()))));
    assertTrue(run(() -> queries.report(view)).isEmpty());
  }

  SharedDshRuntimeIntent command(UUID operation) {
    return run(
        () ->
            store.tx(
                () -> {
                  try {
                    return SharedDshRuntimeIntent.parseFrom(
                        (byte[])
                            store
                                .one(
                                    "SELECT intent FROM shared_dsh_operation WHERE tenant_id=? AND"
                                        + " id=?",
                                    tenant,
                                    operation)
                                .get("intent"));
                  } catch (Exception e) {
                    throw new IllegalStateException(e);
                  }
                }));
  }

  auriga.workspace.app.SharedDshAdmin admin() {
    return new auriga.workspace.app.SharedDshAdmin(
        store,
        service,
        new auriga.workspace.app.SharedDshMaintenance(store, service, inputs, clock),
        inputs,
        clock);
  }

  @Test
  void recoveryTargetCancelTimeoutStopsSharedPoolWithoutRetiringSiblingPool() throws Exception {
    UUID member = UUID.randomUUID(), sibling = UUID.randomUUID();
    ready(member);
    UUID promotion = change(member, "dedicated", "promote");
    finish(promotion);
    var other = ready(sibling);
    UUID id = change(member, "shared", "demote");
    run(
        () -> {
          service.failOperation(id, "prepare-failed");
          service.retryRecovery(id);
          return null;
        });
    for (int n = 0; n < 6 && !op(id).get("recovery_stage").equals("cancel-target"); n++) {
      var command = SharedDshRuntimeIntent.parseFrom((byte[]) op(id).get("recovery_intent"));
      var receipt = ack(command);
      switch (command.getAction()) {
        case "stop-pool" -> receipt.setExecutionTreeStopped(true);
        case "discard-sessions" -> receipt.setSessionsDiscarded(true);
        case "archive-reset" ->
            receipt
                .setWorkspaceEmpty(true)
                .setArchiveId(UUID.randomUUID().toString())
                .setArchiveExpiresAt(seconds + 2592000);
        default -> {}
      }
      assertTrue(run(() -> service.receipt(receipt.build())));
    }
    assertEquals("cancel-target", op(id).get("recovery_stage"));
    seconds += 30;
    run(
        () -> {
          service.recover();
          return null;
        });
    assertEquals("stop-target", op(id).get("recovery_stage"));
    var stop = SharedDshRuntimeIntent.parseFrom((byte[]) op(id).get("recovery_intent"));
    assertEquals(
        other.binding().getPhysicalInstanceId(), stop.getBinding().getPhysicalInstanceId());
    assertTrue(run(() -> service.receipt(ack(stop).setExecutionTreeStopped(true).build())));
    assertNotEquals("retired", poolRow(other.binding().getPhysicalInstanceId()).get("state"));
    finishRecovery(id);
    assertEquals("unavailable", run(() -> service.current(sibling, session)).state());
  }

  @Test
  void browserPlanPersistsOrderRechecksEntitlementsAndCompletesOnlyAfterAllReceipts() {
    UUID first = UUID.randomUUID(), second = UUID.randomUUID();
    UUID a = legacy(first), b = legacy(second);
    var admin = admin();
    var initial = run(() -> admin.member(first));
    run(() -> admin.grant(actor, session, first, true, "allow", "allow", initial.etag()));
    var request =
        new auriga.workspace.app.SharedDshAdmin.PlanRequest(
            List.of(
                new auriga.workspace.app.SharedDshAdmin.Member(second, b, "shared"),
                new auriga.workspace.app.SharedDshAdmin.Member(first, a, "dedicated")),
            "rebuild");
    var saved = run(() -> admin.save(actor, session, null, request, "plan", null));
    UUID id = UUID.fromString(saved.body().get("planId").toString());
    assertEquals(
        id.toString(),
        run(() -> admin.save(actor, session, null, request, "plan", null))
            .body()
            .get("planId")
            .toString());
    assertEquals(saved.etag(), run(() -> admin().plan(id)).etag());
    var entitlement = run(() -> admin.member(first));
    var revoked =
        run(
            () ->
                admin.grant(actor, session, first, false, "revoke", "revoke", entitlement.etag()));
    assertThrows(
        auriga.common.error.AurigaException.class,
        () -> run(() -> admin.start(actor, session, id, "start", saved.etag())));
    run(() -> admin.grant(actor, session, first, true, "restore", "restore", revoked.etag()));
    var started = run(() -> admin.start(actor, session, id, "start", saved.etag()));
    assertEquals("running", started.body().get("state"));
    var members = (List<Map<String, Object>>) started.body().get("members");
    assertEquals(second, members.get(0).get("memberId"));
    assertEquals(first, members.get(1).get("memberId"));
    UUID op1 = (UUID) members.get(0).get("operationId"),
        op2 = (UUID) members.get(1).get("operationId");
    finish(op1);
    assertNotEquals("completed", run(() -> admin.progress(id)).body().get("state"));
    finish(op2);
    assertEquals("completed", run(() -> admin().progress(id)).body().get("state"));
    assertEquals("completed", run(() -> admin().plan(id)).body().get("state"));
    assertEquals(
        started.etag(), run(() -> admin().start(actor, session, id, "start", saved.etag())).etag());
    assertThrows(
        auriga.common.error.AurigaException.class,
        () -> TenantContext.call(UUID.randomUUID(), () -> admin.plan(id)));
  }

  @Test
  void normalDedicatedStopWaitIsDrainingAndRecoveryCancelEscalatesAtThirtySeconds()
      throws Exception {
    UUID member = UUID.randomUUID();
    ready(member);
    UUID promotion = change(member, "dedicated", "promotion");
    finish(promotion);
    UUID demotion = change(member, "shared", "demotion");
    assertTrue(run(() -> service.receipt(ack(command(demotion)).build())));
    assertEquals("stop-pool", command(demotion).getAction());
    assertEquals("draining", run(() -> service.switchView(demotion)).getState().getValue());
    assertNull(run(() -> service.switchView(demotion)).getFailureCode());
    run(
        () -> {
          service.failOperation(demotion, "prepare-failed");
          service.retryRecovery(demotion);
          return null;
        });
    var cancel = SharedDshRuntimeIntent.parseFrom((byte[]) op(demotion).get("recovery_intent"));
    seconds += 29;
    run(
        () -> {
          service.recover();
          return null;
        });
    assertEquals("cancel-source", op(demotion).get("recovery_stage"));
    seconds++;
    run(
        () -> {
          service.recover();
          return null;
        });
    assertEquals("stop-source", op(demotion).get("recovery_stage"));
    assertFalse(run(() -> service.receipt(ack(cancel).build())));
    var stopId = op(demotion).get("recovery_id");
    service = new SharedDshPlacements(store, inputs, b -> probe, clock);
    run(
        () -> {
          service.recover();
          return null;
        });
    assertEquals(stopId, op(demotion).get("recovery_id"));
  }

  @Test
  void browserCompositeCasAndIdempotencyShareOneMemberBoundary() {
    var admin = admin();
    UUID member = UUID.randomUUID();
    var initial = run(() -> admin.member(member));
    assertFalse(initial.body().containsKey("placement"));
    assertEquals(initial.etag(), run(() -> admin.member(member)).etag());
    var granted =
        run(() -> admin.grant(actor, session, member, true, "grant", "grant-key", initial.etag()));
    assertNotEquals(initial.etag(), granted.etag());
    assertEquals(
        granted.etag(),
        run(() -> admin.grant(actor, session, member, true, "grant", "grant-key", initial.etag()))
            .etag());
    assertEquals(
        "common.conflict",
        assertThrows(
                auriga.common.error.AurigaException.class,
                () ->
                    run(
                        () ->
                            admin.grant(
                                actor,
                                session,
                                member,
                                false,
                                "grant",
                                "grant-key",
                                initial.etag())))
            .errorCode()
            .code());
    ready(member);
    var current = run(() -> admin.member(member));
    assertNotEquals(granted.etag(), current.etag());
    assertEquals(
        "common.precondition_failed",
        assertThrows(
                auriga.common.error.AurigaException.class,
                () ->
                    run(
                        () ->
                            admin.switchMode(
                                actor,
                                session,
                                member,
                                "dedicated",
                                "switch",
                                "stale",
                                granted.etag())))
            .errorCode()
            .code());
    assertEquals(
        428,
        assertThrows(
                auriga.common.error.AurigaException.class,
                () ->
                    run(
                        () ->
                            admin.switchMode(
                                actor, session, member, "dedicated", "switch", "missing", null)))
            .errorCode()
            .httpStatus());
    assertThrows(
        auriga.common.error.AurigaException.class,
        () ->
            run(
                () ->
                    admin.switchMode(
                        actor, session, member, "dedicated", "switch", "numeric", "\"1\"")));
    var switched =
        run(
            () ->
                admin.switchMode(
                    actor, session, member, "dedicated", "switch", "switch-key", current.etag()));
    assertEquals(
        switched.etag(),
        run(() ->
                admin.switchMode(
                    actor, session, member, "dedicated", "switch", "switch-key", current.etag()))
            .etag());
    assertEquals(
        switched.body().get("operationId").toString(),
        run(() -> admin.lookup(actor, member, "switch-key")).body().get("operationId").toString());
    assertThrows(
        auriga.common.error.AurigaException.class,
        () -> run(() -> admin.lookup(UUID.randomUUID(), member, "switch-key")));
    assertThrows(
        auriga.common.error.AurigaException.class,
        () ->
            run(
                () ->
                    admin.grant(
                        actor, session, member, false, "revoke", "revoke", switched.etag())));
    seconds += 86401;
    assertThrows(
        auriga.common.error.AurigaException.class,
        () -> run(() -> admin.lookup(actor, member, "switch-key")));
  }

  @Test
  void browserEntitlementDeniesDedicatedAndIsTenantScoped() {
    UUID member = UUID.randomUUID();
    ready(member);
    var admin = admin();
    var view = run(() -> admin.member(member));
    assertEquals(
        "common.forbidden",
        assertThrows(
                auriga.common.error.AurigaException.class,
                () ->
                    run(
                        () ->
                            admin.switchMode(
                                actor, session, member, "dedicated", "switch", "key", view.etag())))
            .errorCode()
            .code());
    var other = TenantContext.call(UUID.randomUUID(), () -> admin.member(member));
    assertFalse(other.body().containsKey("placement"));
    assertNotEquals(view.etag(), other.etag());
    authorityAvailable = false;
    assertEquals(
        "common.unavailable",
        assertThrows(
                auriga.common.error.AurigaException.class, () -> run(() -> admin.member(member)))
            .errorCode()
            .code());
  }

  @Test
  void tenantRlsAndTwentyRegisteredFourActiveOnePerMember() {
    List<UUID> members = new ArrayList<>();
    String pool = null;
    for (int n = 0; n < 20; n++) {
      UUID m = UUID.randomUUID();
      members.add(m);
      var p = ready(m);
      if (pool == null) pool = p.binding().getPhysicalInstanceId();
      else assertEquals(pool, p.binding().getPhysicalInstanceId());
    }
    assertEquals(
        "common.conflict",
        assertThrows(auriga.common.error.AurigaException.class, () -> allocate(UUID.randomUUID()))
            .errorCode()
            .code());
    assertEquals(
        1,
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM shared_dsh_pool WHERE tenant_id=? AND mode='shared'",
                            Long.class,
                            tenant))));
    for (int n = 0; n < 4; n++) {
      UUID m = members.get(n);
      run(
          () -> {
            service.admit(m, session, UUID.randomUUID());
            return null;
          });
    }
    assertThrows(
        RuntimeException.class,
        () ->
            run(
                () -> {
                  service.admit(members.get(4), session, UUID.randomUUID());
                  return null;
                }));
    assertThrows(
        RuntimeException.class,
        () ->
            run(
                () -> {
                  service.admit(members.getFirst(), session, UUID.randomUUID());
                  return null;
                }));
    UUID foreign = UUID.randomUUID();
    assertThrows(
        RuntimeException.class,
        () ->
            TenantContext.call(
                foreign, () -> service.resolve(members.getFirst(), UUID.randomUUID(), session)));
    assertNotEquals(
        pool,
        TenantContext.call(foreign, () -> service.allocate(UUID.randomUUID(), session))
            .binding()
            .getPhysicalInstanceId());
  }

  @Test
  void timeoutIsDurableBlockedUntilExternalStopReceiptAndNeverRestoresSessions() {
    UUID member = UUID.randomUUID();
    var p = ready(member);
    UUID op =
        run(
            () ->
                service.switchMode(
                    actor, session, member, "dedicated", 1, "switch-1", "test switch"));
    assertEquals(
        op,
        run(
            () ->
                service.switchMode(
                    actor, session, member, "dedicated", 1, "switch-1", "test switch")));
    assertThrows(
        RuntimeException.class,
        () ->
            run(
                () ->
                    service.switchMode(
                        actor, session, member, "dedicated", 1, "switch-2", "test switch")));
    var cancel = command(op);
    seconds += 30;
    service = new SharedDshPlacements(store, inputs, b -> probe, clock);
    run(
        () -> {
          service.recover();
          return null;
        });
    var stop = command(op);
    assertEquals("stop-pool", stop.getAction());
    assertFalse(run(() -> service.receipt(ack(cancel).build())));
    assertFalse(run(() -> service.receipt(ack(stop).build())));
    assertThrows(
        RuntimeException.class,
        () ->
            run(
                () ->
                    service.resolve(
                        member, UUID.fromString(p.binding().getPlacementId()), session)));
    assertTrue(run(() -> service.receipt(ack(stop).setExecutionTreeStopped(true).build())));
    var discard = command(op);
    assertEquals("discard-sessions", discard.getAction());
    assertTrue(run(() -> service.receipt(ack(discard).setSessionsDiscarded(true).build())));
    var archive = command(op);
    assertEquals("archive-reset", archive.getAction());
    assertFalse(run(() -> service.receipt(ack(archive).setWorkspaceEmpty(true).build())));
    assertTrue(
        run(
            () ->
                service.receipt(
                    ack(archive)
                        .setWorkspaceEmpty(true)
                        .setArchiveId(UUID.randomUUID().toString())
                        .setArchiveExpiresAt(seconds + 2592000)
                        .build())));
    var prepare = command(op);
    assertEquals("prepare-empty", prepare.getAction());
    assertTrue(run(() -> service.receipt(ack(prepare).setWorkspaceEmpty(true).build())));
    probe = false;
    assertFalse(run(() -> service.commit(op)));
    probe = true;
    assertTrue(run(() -> service.commit(op)));
    var next =
        run(() -> service.resolve(member, UUID.fromString(p.binding().getPlacementId()), session));
    assertEquals(2, next.binding().getEpoch());
    assertEquals(DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED, next.binding().getMode());
    assertFalse(run(() -> service.receipt(ack(cancel).build())));
    authorityAvailable = false;
    assertThrows(
        RuntimeException.class,
        () ->
            run(
                () ->
                    service.resolve(
                        member, UUID.fromString(p.binding().getPlacementId()), session)));
  }

  UUID change(UUID member, String target, String key) {
    var p = run(() -> service.current(member, session));
    return run(
        () ->
            service.switchMode(
                actor, session, member, target, p.binding().getRevision(), key, "test"));
  }

  void finish(UUID operation) {
    for (int n = 0; n < 6; n++) {
      var cmd = command(operation);
      var ack = ack(cmd);
      switch (cmd.getAction()) {
        case "cooperative-cancel" -> {}
        case "stop-pool" -> ack.setExecutionTreeStopped(true);
        case "discard-sessions" -> ack.setSessionsDiscarded(true);
        case "archive-reset" ->
            ack.setWorkspaceEmpty(true)
                .setArchiveId(UUID.randomUUID().toString())
                .setArchiveExpiresAt(seconds + 2592000);
        case "prepare-empty" -> ack.setWorkspaceEmpty(true);
        default -> fail("Unknown action " + cmd.getAction());
      }
      assertTrue(run(() -> service.receipt(ack.build())));
      if (cmd.getAction().equals("prepare-empty")) {
        assertTrue(run(() -> service.commit(operation)));
        return;
      }
    }
    fail("Rebuild did not finish");
  }

  SharedDshSessionBinding sessionBinding(SharedDshAuthority.Placement p, UUID id) {
    var b = p.binding();
    return SharedDshSessionBinding.newBuilder()
        .setTenantId(b.getTenantId())
        .setMemberId(b.getMemberId())
        .setPlacementId(b.getPlacementId())
        .setPhysicalInstanceId(b.getPhysicalInstanceId())
        .setMode(b.getMode())
        .setEpoch(b.getEpoch())
        .setRevision(b.getRevision())
        .setAuthGeneration(p.authGeneration())
        .setPlatformSessionId(session.toString())
        .setSessionId(id.toString())
        .build();
  }

  @Test
  void cooperativeSwitchBothDirectionsArchivesAndNeverRestoresOldSessions() {
    UUID member = UUID.randomUUID();
    var old = ready(member);
    UUID oldSession = UUID.randomUUID();
    var registered = sessionBinding(old, oldSession);
    assertEquals(registered, run(() -> service.register(registered, "")));
    assertEquals(registered, run(() -> service.register(registered, "")));
    var child = sessionBinding(old, UUID.randomUUID());
    assertEquals(child, run(() -> service.register(child, oldSession.toString())));
    var dedicated = change(member, "dedicated", "promote");
    assertThrows(RuntimeException.class, () -> run(() -> service.resolveSession(oldSession)));
    var wrong = ack(command(dedicated)).setBinding(old.binding().toBuilder().setEpoch(99)).build();
    assertFalse(run(() -> service.receipt(wrong)));
    finish(dedicated);
    assertThrows(RuntimeException.class, () -> run(() -> service.resolveSession(oldSession)));
    assertThrows(RuntimeException.class, () -> run(() -> service.register(registered, "")));
    var archive =
        run(
            () ->
                store.tx(
                    () ->
                        store.one(
                            "SELECT * FROM shared_dsh_operation WHERE tenant_id=? AND id=?",
                            tenant,
                            dedicated)));
    assertNotNull(archive.get("archive_id"));
    assertEquals(seconds + 2592000, ((Number) archive.get("archive_expires_at")).longValue());
    var demote = change(member, "shared", "demote");
    finish(demote);
    var result = run(() -> service.current(member, session));
    assertEquals(DshInstanceMode.DSH_INSTANCE_MODE_SHARED, result.binding().getMode());
    assertEquals(3, result.binding().getEpoch());
    assertEquals(
        0,
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM shared_dsh_session WHERE tenant_id=?",
                            Long.class,
                            tenant))));
  }

  @Test
  void concurrentSwitchesHaveOneWinnerAndOneReservation() throws Exception {
    UUID member = UUID.randomUUID();
    ready(member);
    var barrier = new java.util.concurrent.CyclicBarrier(2);
    try (var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
      var futures = new ArrayList<java.util.concurrent.Future<Boolean>>();
      for (int n = 0; n < 2; n++) {
        String key = "race-" + n;
        futures.add(
            executor.submit(
                () -> {
                  barrier.await();
                  try {
                    run(
                        () ->
                            service.switchMode(
                                actor, session, member, "dedicated", 1, key, "race"));
                    return true;
                  } catch (auriga.common.error.AurigaException e) {
                    assertTrue(
                        Set.of(
                                auriga.common.error.CommonErrors.CONFLICT,
                                auriga.common.error.CommonErrors.PRECONDITION_FAILED)
                            .contains(e.errorCode()));
                    return false;
                  }
                }));
      }
      int winners = 0;
      for (var future : futures)
        if (future.get(20, java.util.concurrent.TimeUnit.SECONDS)) winners++;
      assertEquals(1, winners);
    }
    assertEquals(
        1,
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM shared_dsh_operation WHERE tenant_id=?",
                            Long.class,
                            tenant))));
    assertEquals(
        2,
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM shared_dsh_pool WHERE tenant_id=?",
                            Long.class,
                            tenant))));
  }

  @Test
  void authorizationSetsAndMemoryCannotBeUnionedOrSilentlyMoveExistingMembers() {
    UUID a = UUID.randomUUID(), b = UUID.randomUUID();
    var first = ready(a);
    digests.put(b, "sha256:" + "b".repeat(64));
    assertEquals(
        "shared.binding_mismatch",
        assertThrows(auriga.common.error.AurigaException.class, () -> ready(b)).errorCode().code());
    run(
        () -> {
          service.memory(UUID.fromString(first.binding().getPhysicalInstanceId()), 80);
          return null;
        });
    assertThrows(
        RuntimeException.class,
        () ->
            run(
                () -> {
                  service.admit(a, session, UUID.randomUUID());
                  return null;
                }));
    assertEquals(
        "common.conflict",
        assertThrows(auriga.common.error.AurigaException.class, () -> allocate(UUID.randomUUID()))
            .errorCode()
            .code());
    assertEquals(
        1,
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM shared_dsh_pool WHERE tenant_id=? AND mode='shared'",
                            Long.class,
                            tenant))));
    assertEquals(first.binding(), run(() -> service.current(a, session)).binding());
    digests.put(a, "sha256:" + "c".repeat(64));
    assertThrows(
        RuntimeException.class,
        () ->
            run(
                () ->
                    service.resolve(
                        a, UUID.fromString(first.binding().getPlacementId()), session)));
  }

  @Test
  void fifthActiveMemberDoesNotCauseAnExistingSessionToMove() {
    List<UUID> members = new ArrayList<>();
    String pool = null;
    for (int n = 0; n < 5; n++) {
      UUID member = UUID.randomUUID();
      members.add(member);
      var p = ready(member);
      pool = p.binding().getPhysicalInstanceId();
    }
    for (int n = 0; n < 4; n++) {
      UUID member = members.get(n);
      run(
          () -> {
            service.admit(member, session, UUID.randomUUID());
            return null;
          });
    }
    String original = pool;
    assertThrows(
        RuntimeException.class,
        () ->
            run(
                () -> {
                  service.admit(members.get(4), session, UUID.randomUUID());
                  return null;
                }));
    assertEquals(
        original,
        run(() -> service.current(members.get(4), session)).binding().getPhysicalInstanceId());
    assertEquals(original, allocate(UUID.randomUUID()).binding().getPhysicalInstanceId());
  }

  @Test
  void crashAtEveryStepResendsSameIntentAndRejectsLateAck() {
    UUID member = UUID.randomUUID();
    ready(member);
    UUID op = change(member, "dedicated", "crash");
    for (int n = 0; n < 4; n++) {
      var before = command(op);
      run(
          () -> {
            for (var delivery : service.pending()) service.delivered(delivery.id());
            return null;
          });
      service = new SharedDshPlacements(store, inputs, b -> probe, clock);
      run(
          () -> {
            service.recover();
            return null;
          });
      assertEquals(before, command(op));
      assertTrue(
          run(() -> service.pending()).stream()
              .anyMatch(d -> Arrays.equals(d.payload(), before.toByteArray())));
      var receipt = ack(before);
      switch (before.getAction()) {
        case "discard-sessions" -> receipt.setSessionsDiscarded(true);
        case "archive-reset" ->
            receipt
                .setWorkspaceEmpty(true)
                .setArchiveId(UUID.randomUUID().toString())
                .setArchiveExpiresAt(seconds + 2592000);
        case "prepare-empty" -> receipt.setWorkspaceEmpty(true);
        default -> {}
      }
      assertTrue(run(() -> service.receipt(receipt.build())));
      assertFalse(run(() -> service.receipt(receipt.build())));
    }
    service = new SharedDshPlacements(store, inputs, b -> probe, clock);
    assertTrue(run(() -> service.commit(op)));
    assertTrue(run(() -> service.commit(op)));
    assertEquals(2, run(() -> service.current(member, session)).binding().getEpoch());
  }

  UUID legacy(UUID member) {
    UUID id = UUID.randomUUID();
    byte[] random = new byte[32];
    new java.security.SecureRandom().nextBytes(random);
    var spec =
        InstanceSpec.newBuilder()
            .setInstanceId(id.toString())
            .setTenantId(tenant.toString())
            .setOwnerId(member.toString())
            .setGeneration(1)
            .setDesired(DesiredState.DESIRED_STATE_RUNNING)
            .build();
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "INSERT INTO"
                            + " instance(id,tenant_id,owner_id,name,spec,generation,token_hash,token_encrypted,last_activity_at,created_at,updated_at)"
                            + " VALUES(?,?,?,?,?,1,?,?,?,?,?)",
                        id,
                        tenant,
                        member,
                        "legacy",
                        spec.toByteArray(),
                        random,
                        random,
                        java.sql.Timestamp.from(clock.instant()),
                        java.sql.Timestamp.from(clock.instant()),
                        java.sql.Timestamp.from(clock.instant()))));
    return id;
  }

  @Test
  void stoppedLegacyInstanceRequiresMigrationAndIsPreserved() {
    UUID member = UUID.randomUUID(), id = legacy(member);
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "UPDATE instance SET phase='stopped',ready=false WHERE id=?", id)));
    var before = instanceSnapshot(id);
    var error = assertThrows(auriga.common.error.AurigaException.class, () -> allocate(member));
    assertEquals("shared.legacy_migration_required", error.errorCode().code());
    assertEquals(409, error.errorCode().httpStatus());
    assertEquals(before, instanceSnapshot(id));
    assertEquals(
        0L,
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM shared_dsh_placement WHERE tenant_id=? AND member_id=?",
                            Long.class,
                            tenant,
                            member))));
  }

  private String instanceSnapshot(UUID id) {
    return run(
        () ->
            store.tx(
                () ->
                    store.jdbc.queryForObject(
                        "SELECT to_jsonb(i)::text FROM instance i WHERE id=?", String.class, id)));
  }

  @Test
  void firstAllocationWithoutLegacyInstanceCreatesSharedPlacement() {
    UUID member = UUID.randomUUID();
    var created = allocate(member);
    assertEquals(
        "shared", auriga.workspace.domain.SharedDshPolicy.mode(created.binding().getMode()));
    assertEquals(created, run(() -> service.current(member, session)));
  }

  auriga.workspace.app.SharedDshMaintenance maintenance() {
    return new auriga.workspace.app.SharedDshMaintenance(store, service, inputs, clock);
  }

  @Test
  void explicitMaintenanceExportWindowBulkRebuildAndContinueDedicatedSurviveRestart() {
    UUID shared = UUID.randomUUID(), dedicated = UUID.randomUUID();
    UUID a = legacy(shared), b = legacy(dedicated), batch = UUID.randomUUID();
    assertThrows(RuntimeException.class, () -> allocate(shared));
    var choices =
        List.of(
            new auriga.workspace.app.SharedDshMaintenance.Choice(shared, a, false),
            new auriga.workspace.app.SharedDshMaintenance.Choice(dedicated, b, true));
    run(
        () -> {
          maintenance().plan(actor, session, batch, 1030, choices);
          return null;
        });
    run(
        () -> {
          maintenance().plan(actor, session, batch, 1030, choices);
          return null;
        });
    assertThrows(
        RuntimeException.class, () -> run(() -> maintenance().start(actor, session, batch)));
    assertFalse(run(() -> store.tx(() -> (Boolean) store.instance(a).get("shared_rebuild_hold"))));
    seconds = 1030;
    var started = run(() -> maintenance().start(actor, session, batch));
    assertEquals(2, started.size());
    assertEquals(started, run(() -> maintenance().start(actor, session, batch)));
    assertTrue(run(() -> store.tx(() -> (Boolean) store.instance(a).get("shared_rebuild_hold"))));
    assertEquals(
        DesiredState.DESIRED_STATE_STOPPED,
        run(
            () ->
                store.tx(
                    () ->
                        auriga.workspace.app.WorkspaceService.spec(store.instance(a))
                            .getDesired())));
    service = new SharedDshPlacements(store, inputs, c -> probe, clock);
    finish(started.getFirst().operation());
    var mid = run(() -> maintenance().progress(actor, session, batch));
    assertEquals(1, mid.stream().filter(p -> p.state().equals("succeeded")).count());
    finish(started.getLast().operation());
    var completed = run(() -> maintenance().progress(actor, session, batch));
    assertTrue(
        completed.stream()
            .allMatch(
                p ->
                    p.state().equals("succeeded")
                        && p.archive() != null
                        && p.archiveExpiresAt() == seconds + 2592000));
    assertEquals(
        DshInstanceMode.DSH_INSTANCE_MODE_SHARED,
        run(() -> service.current(shared, session)).binding().getMode());
    assertEquals(
        DshInstanceMode.DSH_INSTANCE_MODE_DEDICATED,
        run(() -> service.current(dedicated, session)).binding().getMode());
    assertNotEquals(
        a.toString(),
        run(() -> service.current(shared, session)).binding().getPhysicalInstanceId());
    assertNotEquals(
        b.toString(),
        run(() -> service.current(dedicated, session)).binding().getPhysicalInstanceId());
    assertEquals(
        2,
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM instance WHERE tenant_id=? AND deleted AND"
                                + " shared_rebuild_hold AND NOT purge_data",
                            Long.class,
                            tenant))));
    assertThrows(
        RuntimeException.class,
        () ->
            TenantContext.call(
                UUID.randomUUID(), () -> maintenance().progress(actor, session, batch)));
  }

  @Test
  void legacyMaintenanceStopUsesOnlyOriginalNodeAndRequiresRealConfirmation() throws Exception {
    UUID member = UUID.randomUUID(), id = legacy(member);
    UUID original = UUID.randomUUID(), unrelated = UUID.randomUUID();
    run(
        () ->
            store.tx(
                () -> {
                  for (UUID node : List.of(original, unrelated))
                    store.jdbc.update(
                        "INSERT INTO node(id,tenant_id,name,hostname,os,arch,agent_version,sealing_key,certificate_serial,certificate_expires_at,joined_at,schedulable) VALUES(?,?,'test','example.com','linux','amd64','test',?,?,now()+interval '1 day',now(),true)",
                        node,
                        tenant,
                        new byte[32],
                        node.toString());
                  return store.jdbc.update(
                      "UPDATE instance SET node_id=? WHERE id=?", original, id);
                }));
    var resident = ready(UUID.randomUUID());
    UUID targetPool = UUID.fromString(resident.binding().getPhysicalInstanceId());
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "INSERT INTO shared_dsh_pool_node(tenant_id,pool_id,node_id) VALUES(?,?,?)",
                        tenant,
                        targetPool,
                        original)));
    var admin = admin();
    var plan =
        new auriga.workspace.app.SharedDshAdmin.PlanRequest(
            List.of(new auriga.workspace.app.SharedDshAdmin.Member(member, id, "shared")),
            "test rebuild");
    var saved = run(() -> admin.save(actor, session, null, plan, "plan", null));
    var batch = UUID.fromString(saved.body().get("planId").toString());
    var started = run(() -> admin.start(actor, session, batch, "start", saved.etag()));
    var operation =
        (UUID)
            ((List<Map<String, Object>>) started.body().get("members"))
                .getFirst()
                .get("operationId");
    seconds += 31;
    run(
        () -> {
          service.recover();
          return null;
        });
    var runtime = new SharedDshNodeRuntime(store, service);
    assertTrue(run(() -> store.tx(() -> runtime.pending(original, null))).deliveries().isEmpty());
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "UPDATE instance SET observed_generation=generation,phase='stopped' WHERE id=?",
                        id)));
    assertTrue(run(() -> store.tx(() -> runtime.pending(unrelated, null))).deliveries().isEmpty());
    var delivery =
        run(() -> store.tx(() -> runtime.pending(original, null))).deliveries().getFirst();
    assertEquals("stop-pool", delivery.intent().getAction());
    assertEquals(operation.toString(), delivery.intent().getOperationId());
    var stop = ack(delivery.intent()).setExecutionTreeStopped(true).build();
    assertFalse(run(() -> store.tx(() -> runtime.receipt(unrelated, delivery, stop))));
    assertFalse(
        run(
            () ->
                store.tx(
                    () ->
                        runtime.receipt(
                            original,
                            delivery,
                            stop.toBuilder().setExecutionTreeStopped(false).build()))));
    assertFalse(run(() -> runtime.mayArchiveParkedLegacy(original, operation, 2)));
    assertTrue(run(() -> store.tx(() -> runtime.receipt(original, delivery, stop))));
    assertFalse(run(() -> store.tx(() -> runtime.receipt(original, delivery, stop))));
    assertTrue(run(() -> runtime.mayArchiveParkedLegacy(original, operation, 2)));
    assertFalse(run(() -> runtime.mayArchiveParkedLegacy(unrelated, operation, 2)));
    assertFalse(run(() -> runtime.mayArchiveParkedLegacy(original, operation, 1)));
    var archive =
        run(() -> runtime.parkedLegacyArchiveIntent(original, operation, 2)).orElseThrow();
    assertEquals(delivery.intent().getBinding(), archive.getSource());
    var copied =
        LegacyWorkspaceArchiveReceipt.newBuilder()
            .setIntent(archive)
            .setArchiveDigest("sha256:" + "a".repeat(64))
            .build();
    assertTrue(run(() -> runtime.pendingLegacyArchive(original)).isEmpty());
    assertFalse(run(() -> runtime.recordLegacyArchive(original, archive, copied)));
    assertFalse(run(() -> runtime.queueLegacyArchive(unrelated, operation, 2)));
    assertEquals(
        "not-requested",
        run(() -> admin().legacyArchiveStatus(batch, operation)).body().get("state"));
    var parked = run(() -> admin.progress(batch));
    assertThrows(
        auriga.common.error.AurigaException.class,
        () ->
            run(
                () ->
                    admin.requestLegacyArchive(
                        actor, session, batch, operation, "copy", "\"stale\"")));
    assertTrue(run(() -> runtime.pendingLegacyArchive(original)).isEmpty());
    var requested =
        run(
            () ->
                admin.requestLegacyArchive(
                    actor, session, batch, operation, "copy", parked.etag()));
    assertEquals(
        requested.etag(),
        run(() ->
                admin.requestLegacyArchive(actor, session, batch, operation, "copy", parked.etag()))
            .etag());
    assertEquals("blocked", requested.body().get("state"));
    assertEquals(
        "requested", run(() -> admin().legacyArchiveStatus(batch, operation)).body().get("state"));
    assertThrows(
        auriga.common.error.AurigaException.class,
        () -> run(() -> admin().legacyArchiveStatus(UUID.randomUUID(), operation)));
    long queuedAt = seconds;
    for (int attempt = 0; attempt < 3; attempt++) {
      assertEquals(archive, run(() -> runtime.pendingLegacyArchive(original)).orElseThrow());
      assertTrue(run(() -> runtime.pendingLegacyArchive(original)).isEmpty());
      if (attempt < 2) {
        seconds += SharedDshNodeRuntime.LEGACY_ARCHIVE_ATTEMPT_SECONDS - 1;
        assertTrue(run(() -> runtime.pendingLegacyArchive(original)).isEmpty());
        seconds++;
      }
    }
    assertEquals(
        "requested", run(() -> admin.legacyArchiveStatus(batch, operation)).body().get("state"));
    seconds = queuedAt + 3 * SharedDshNodeRuntime.LEGACY_ARCHIVE_ATTEMPT_SECONDS + 1;
    assertEquals(
        "unconfirmed", run(() -> admin.legacyArchiveStatus(batch, operation)).body().get("state"));
    assertTrue(run(() -> runtime.pendingLegacyArchive(original)).isEmpty());
    assertFalse(run(() -> runtime.recordLegacyArchive(original, archive, copied)));
    seconds = queuedAt + 901;
    assertTrue(run(() -> runtime.pendingLegacyArchive(original)).isEmpty());
    assertFalse(run(() -> runtime.recordLegacyArchive(original, archive, copied)));
    // A new explicit copy approval revives an expired request, on the same held source.
    run(
        () ->
            admin.requestLegacyArchive(
                actor,
                session,
                batch,
                operation,
                "reauthorize-copy",
                run(() -> admin.progress(batch)).etag()));
    assertEquals(archive, run(() -> runtime.pendingLegacyArchive(original)).orElseThrow());
    assertTrue(run(() -> runtime.pendingLegacyArchive(unrelated)).isEmpty());
    assertFalse(run(() -> runtime.recordLegacyArchive(unrelated, archive, copied)));
    assertFalse(
        run(
            () ->
                runtime.recordLegacyArchive(
                    original,
                    archive,
                    copied.toBuilder()
                        .setIntent(archive.toBuilder().setStoppedGeneration(3))
                        .build())));
    assertTrue(run(() -> runtime.recordLegacyArchive(original, archive, copied)));
    assertTrue(run(() -> runtime.pendingLegacyArchive(original)).isEmpty());
    assertEquals(
        Map.of("planId", batch, "operationId", operation, "state", "verified"),
        run(() -> admin().legacyArchiveStatus(batch, operation)).body());
    assertTrue(run(() -> runtime.recordLegacyArchive(original, archive, copied)));
    assertFalse(
        run(
            () ->
                runtime.recordLegacyArchive(
                    original,
                    archive,
                    copied.toBuilder().setArchiveDigest("sha256:" + "b".repeat(64)).build())));
    assertFalse(
        TenantContext.call(
            UUID.randomUUID(), () -> runtime.mayArchiveParkedLegacy(original, operation, 2)));
    var op = op(operation);
    assertEquals(true, op.get("source_stopped"));
    assertEquals("blocked", op.get("state"));
    assertEquals("recovery-required", op.get("failure_code"));
    assertEquals(false, op.get("sessions_discarded"));
    assertNull(op.get("archive_id"));
    var parkedIntent = SharedDshRuntimeIntent.parseFrom((byte[]) op.get("intent"));
    assertFalse(run(() -> service.receipt(ack(parkedIntent).setSessionsDiscarded(true).build())));
    run(
        () -> {
          service.recover();
          return null;
        });
    for (var deliveryRow : run(() -> service.pendingRuntime(null))) {
      assertNotEquals(
          operation.toString(),
          SharedDshRuntimeIntent.parseFrom(deliveryRow.payload()).getOperationId());
    }
    assertEquals("switching", run(() -> service.current(member, session)).state());

    assertEquals(targetPool, op.get("target_pool"));
    var residentView = run(() -> service.resourceView(resident.binding()));
    run(
        () ->
            service.reportResource(
                SharedDshResourceReport.newBuilder()
                    .setSchemaVersion(1)
                    .setBinding(resident.binding())
                    .setViewId(residentView.getViewId())
                    .setStatus("rejected")
                    .setReason("cleanup-unconfirmed")
                    .setObservedAt(seconds)
                    .build()));
    var targetStop =
        run(
            () ->
                store.tx(
                    () ->
                        store.one(
                            "SELECT * FROM shared_dsh_pool_stop WHERE tenant_id=? AND pool_id=?",
                            tenant,
                            targetPool)));
    var targetIntent = SharedDshRuntimeIntent.parseFrom((byte[]) targetStop.get("intent"));
    assertTrue(run(() -> service.receipt(ack(targetIntent).setExecutionTreeStopped(true).build())));
    UUID targetStopId = (UUID) targetStop.get("id");
    var recovery =
        run(() -> service.requestStoppedPoolRecovery(actor, session, targetPool, targetStopId));
    assertTrue(run(() -> service.stoppedPoolRecoveryIsCurrent(recovery, original)));
    assertEquals("blocked", op(operation).get("state"));
    assertFalse((boolean) op(operation).get("sessions_discarded"));
    // The exception above does not apply once the migration's action changes.
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "UPDATE shared_dsh_operation SET action='archive-reset' WHERE tenant_id=? AND id=?",
                        tenant,
                        operation)));
    assertFalse(run(() -> service.stoppedPoolRecoveryIsCurrent(recovery, original)));
  }

  @Test
  void approvedEmptySharedWorkspaceQueuesOnlyExactLegacyPurgeAfterEntryProbe() throws Exception {
    exerciseLegacyCleanup(CleanupScenario.normal);
  }

  @Test
  void awaitingLegacyCleanupOccupiesOnlyOneOfTwentyPlaces() throws Exception {
    exerciseLegacyCleanup(CleanupScenario.fillPool);
  }

  @Test
  void emptyPoolRecoveryRequiresNewMemberPageBeforePendingLegacyPurge() throws Exception {
    exerciseLegacyCleanup(CleanupScenario.recoverBeforeDispatch);
  }

  @Test
  @org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable(
      named = "AURIGA_COMPAT_WORKSPACE_CLASSES",
      matches = ".+")
  void oldWorkspaceTickPreservesMemberAndPendingLegacyCleanup() throws Exception {
    exerciseLegacyCleanup(CleanupScenario.runOldTick);
  }

  @Test
  void memberReloginNeedsCurrentPageAndCanResumeLegacyCleanup() throws Exception {
    exerciseLegacyCleanup(CleanupScenario.relogin);
  }

  @Test
  void planSummaryMatchesMemberProgressOnPurgeFailureAndRetry() throws Exception {
    exerciseLegacyCleanup(CleanupScenario.failedDelivery);
  }

  enum CleanupScenario {
    normal,
    fillPool,
    recoverBeforeDispatch,
    runOldTick,
    relogin,
    failedDelivery
  }

  private void exerciseLegacyCleanup(CleanupScenario scenario) throws Exception {
    boolean fillPool = scenario == CleanupScenario.fillPool;
    boolean recoverBeforeDispatch = scenario == CleanupScenario.recoverBeforeDispatch;
    boolean runOldTick = scenario == CleanupScenario.runOldTick;
    UUID member = UUID.randomUUID(), id = legacy(member), unrelated = legacy(UUID.randomUUID());
    UUID original = UUID.randomUUID();
    run(
        () ->
            store.tx(
                () -> {
                  store.jdbc.update(
                      "INSERT INTO node(id,tenant_id,name,hostname,os,arch,agent_version,sealing_key,certificate_serial,certificate_expires_at,joined_at,schedulable) VALUES(?,?,'test','example.com','linux','amd64','test',?,?,now()+interval '1 day',now(),true)",
                      original,
                      tenant,
                      new byte[32],
                      original.toString());
                  return store.jdbc.update(
                      "UPDATE instance SET node_id=? WHERE id=?", original, id);
                }));
    var resident = ready(UUID.randomUUID());
    UUID target = UUID.fromString(resident.binding().getPhysicalInstanceId());
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "INSERT INTO shared_dsh_pool_node(tenant_id,pool_id,node_id) VALUES(?,?,?)",
                        tenant,
                        target,
                        original)));
    var admin = admin();
    var plan =
        new auriga.workspace.app.SharedDshAdmin.PlanRequest(
            List.of(new auriga.workspace.app.SharedDshAdmin.Member(member, id, "shared")),
            "fresh shared workspace");
    var saved = run(() -> admin.save(actor, session, null, plan, "plan", null));
    var batch = UUID.fromString(saved.body().get("planId").toString());
    var started = run(() -> admin.start(actor, session, batch, "start", saved.etag()));
    var operation =
        (UUID)
            ((List<Map<String, Object>>) started.body().get("members"))
                .getFirst()
                .get("operationId");
    if (runOldTick) {
      // Keep unrelated instance lifecycle outside this rollback fixture's tenant tick.
      run(
          () ->
              store.tx(
                  () ->
                      store.jdbc.update(
                          "UPDATE instance SET shared_rebuild_hold=true WHERE tenant_id=? AND id=?",
                          tenant,
                          unrelated)));
    }
    var unrelatedBefore = instanceSnapshot(unrelated);
    var beforeStop = run(() -> admin.progress(batch));
    assertThrows(
        auriga.common.error.AurigaException.class,
        () ->
            run(
                () ->
                    admin.proceedWithoutLegacyData(
                        actor, session, batch, operation, id, "before-stop", beforeStop.etag())));
    seconds += 31;
    run(
        () -> {
          service.recover();
          return null;
        });
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "UPDATE instance SET observed_generation=generation,phase='stopped' WHERE id=?",
                        id)));
    var runtime = new SharedDshNodeRuntime(store, service);
    var delivery =
        run(() -> store.tx(() -> runtime.pending(original, null))).deliveries().getFirst();
    assertEquals("stop-pool", delivery.intent().getAction());
    var stop = ack(delivery.intent()).setExecutionTreeStopped(true).build();
    assertTrue(run(() -> store.tx(() -> runtime.receipt(original, delivery, stop))));

    var parked = run(() -> admin.progress(batch));
    assertThrows(
        auriga.common.error.AurigaException.class,
        () ->
            run(
                () ->
                    admin.proceedWithoutLegacyData(
                        actor, session, batch, operation, id, "stale", "\"stale\"")));
    assertThrows(
        auriga.common.error.AurigaException.class,
        () ->
            run(
                () ->
                    admin.proceedWithoutLegacyData(
                        actor,
                        session,
                        batch,
                        operation,
                        unrelated,
                        "wrong-instance",
                        parked.etag())));
    var approved =
        run(
            () ->
                admin.proceedWithoutLegacyData(
                    actor, session, batch, operation, id, "purge", parked.etag()));
    assertEquals(
        approved.etag(),
        run(() ->
                admin.proceedWithoutLegacyData(
                    actor, session, batch, operation, id, "purge", parked.etag()))
            .etag());
    assertTrue(legacyDeleteJobs(id).isEmpty());
    assertEquals(false, legacyDeleteState(id).get("deleted"));

    var prepare = command(operation);
    assertEquals("prepare-empty", prepare.getAction());
    assertEquals(target.toString(), prepare.getBinding().getPhysicalInstanceId());
    assertEquals(prepare.getBinding().getPlacementId(), prepare.getOperationId());
    verifyLegacyRollbackState(runOldTick, member, original, operation, "preparing");
    var prepared = ack(prepare).setWorkspaceEmpty(true).build();
    probe = false;
    assertFalse(run(() -> service.confirmInitial(prepared)));
    assertTrue(legacyDeleteJobs(id).isEmpty());
    assertEquals(false, legacyDeleteState(id).get("deleted"));
    probe = true;
    assertTrue(run(() -> service.confirmInitial(prepared)));
    assertTrue(legacyDeleteJobs(id).isEmpty());
    if (fillPool) {
      // The resident and transitioned member already occupy two slots.
      for (int i = 2; i < 20; i++)
        assertEquals(
            target.toString(), allocate(UUID.randomUUID()).binding().getPhysicalInstanceId());
      assertThrows(auriga.common.error.AurigaException.class, () -> allocate(UUID.randomUUID()));
    }
    verifyLegacyRollbackState(runOldTick, member, original, operation, "awaiting-entry");
    var awaiting = run(() -> admin.progress(batch));
    assertEquals(
        "awaiting-entry",
        ((List<Map<String, Object>>) awaiting.body().get("members"))
            .getFirst()
            .get("legacyPurgeState"));
    assertThrows(
        auriga.common.error.AurigaException.class,
        () ->
            run(
                () ->
                    admin.confirmLegacyPurge(
                        actor, session, batch, operation, id, "before-entry", awaiting.etag())));
    var current = run(() -> service.current(member, session));
    assertEquals("ready", current.state());
    assertEquals(target.toString(), current.binding().getPhysicalInstanceId());
    UUID ticket = saveMemberOpen(member, current.binding());
    assertThrows(
        auriga.common.error.AurigaException.class,
        () ->
            run(
                () ->
                    admin.confirmLegacyPurge(
                        actor, session, batch, operation, id, "before-html", awaiting.etag())));
    servedPages.add(ticket);
    var queued =
        run(
            () ->
                admin.confirmLegacyPurge(
                    actor, session, batch, operation, id, "after-entry", awaiting.etag()));
    assertEquals(
        queued.etag(),
        run(() ->
                admin.confirmLegacyPurge(
                    actor, session, batch, operation, id, "after-entry", awaiting.etag()))
            .etag());
    assertEquals("running", queued.body().get("state"));
    verifyLegacyRollbackState(runOldTick, member, original, operation, "queued");
    var deliveries = new auriga.workspace.app.NodeDeliveries(store, clock);
    assertPlanState(admin, batch, "running");
    if (scenario == CleanupScenario.relogin) {
      revokeMember(member, "logout");
      expiredSessions.add(session);
      session = UUID.randomUUID();
      var login = allocate(member);
      assertTrue(login.authGeneration() > current.authGeneration());
      assertTrue(login.binding().getRevision() > current.binding().getRevision());
      assertTrue(
          run(() -> store.tx(() -> deliveries.claim(original, session, Set.of(), true))).isEmpty());
      // Logout preserves ready for a healthy pool. The real logout transaction must
      // invalidate the old cleanup approval without requiring a new runtime prepare.
      assertEquals("ready", login.state());
      assertEquals(login.binding(), command(operation).getBinding());
      run(
          () -> {
            service.recover();
            return null;
          });
      var afterLogin = run(() -> admin.progress(batch));
      assertEquals(
          "awaiting-entry",
          ((List<Map<String, Object>>) afterLogin.body().get("members"))
              .getFirst()
              .get("legacyPurgeState"));
      assertThrows(
          auriga.common.error.AurigaException.class,
          () ->
              run(
                  () ->
                      admin.confirmLegacyPurge(
                          actor, session, batch, operation, id, "old-login", afterLogin.etag())));
      // Even a served receipt for the same binding cannot cross an authorization generation.
      var stale = saveMemberOpen(member, login.binding());
      run(
          () ->
              store.tx(
                  () ->
                      store.jdbc.update(
                          "UPDATE shared_dsh_open SET auth_generation=auth_generation-1 WHERE tenant_id=? AND jti=?",
                          tenant,
                          stale)));
      servedPages.add(stale);
      assertThrows(
          auriga.common.error.AurigaException.class,
          () ->
              run(
                  () ->
                      admin.confirmLegacyPurge(
                          actor,
                          session,
                          batch,
                          operation,
                          id,
                          "old-authority",
                          afterLogin.etag())));
      servedPages.add(saveMemberOpen(member, login.binding()));
      run(
          () ->
              admin.confirmLegacyPurge(
                  actor, session, batch, operation, id, "new-login-page", afterLogin.etag()));
    }
    if (scenario == CleanupScenario.failedDelivery) {
      for (int i = 0; i < auriga.workspace.domain.NodeDeliveryPolicy.MAX_ATTEMPTS; i++) {
        var cmd =
            run(() -> store.tx(() -> deliveries.claim(original, session, Set.of(), true)))
                .getFirst();
        run(
            () ->
                store.tx(
                    () -> {
                      deliveries.timeout(original, session, cmd);
                      return null;
                    }));
        seconds += 300;
      }
      assertPlanState(admin, batch, "blocked");
      var failed = run(() -> admin.progress(batch));
      assertEquals(
          "failed",
          ((List<Map<String, Object>>) failed.body().get("members"))
              .getFirst()
              .get("legacyPurgeState"));
      run(
          () ->
              admin.confirmLegacyPurge(
                  actor, session, batch, operation, id, "retry-after-failure", failed.etag()));
      assertPlanState(admin, batch, "running");
    }
    if (recoverBeforeDispatch) {
      var hello =
          Hello.newBuilder()
              .setOs("linux")
              .addDrivers(RuntimeKind.RUNTIME_KIND_DOCKER)
              .putLabels(SharedDshNodeRuntime.CAPABILITY, SharedDshNodeRuntime.PREPARATION)
              .putLabels(SharedDshNodeRuntime.PROCESS_CAPABILITY, SharedDshNodeRuntime.PROCESS)
              .putLabels(SharedDshPlacements.EMPTY_RECOVERY_CAPABILITY, "fenced-v1")
              .build();
      run(
          () ->
              store.tx(
                  () ->
                      store.jdbc.update(
                          "UPDATE node SET hello=? WHERE tenant_id=? AND id=?",
                          hello.toByteArray(),
                          tenant,
                          original)));
      var resource = run(() -> service.resourceView(resident.binding()));
      run(
          () ->
              service.reportResource(
                  SharedDshResourceReport.newBuilder()
                      .setSchemaVersion(1)
                      .setBinding(resident.binding())
                      .setViewId(resource.getViewId())
                      .setStatus("rejected")
                      .setReason("cleanup-unconfirmed")
                      .setObservedAt(seconds)
                      .build()));
      var stopped =
          run(
              () ->
                  store.tx(
                      () ->
                          store.one(
                              "SELECT intent FROM shared_dsh_pool_stop WHERE tenant_id=? AND pool_id=? AND state='waiting'",
                              tenant,
                              target)));
      var forcedStop = SharedDshRuntimeIntent.parseFrom((byte[]) stopped.get("intent"));
      assertTrue(run(() -> service.receipt(ack(forcedStop).setExecutionTreeStopped(true).build())));
      assertTrue(
          run(() -> store.tx(() -> deliveries.claim(original, session, Set.of(), true))).isEmpty());
      var recovery = run(() -> admin.recoverEmptyPool(actor, session, target, "after-protection"));
      var freshStop = (UUID) recovery.body().get("stopId");
      var stopDelivery =
          run(() -> store.tx(() -> runtime.pending(original, null))).deliveries().stream()
              .filter(d -> freshStop.toString().equals(d.intent().getOperationId()))
              .findFirst()
              .orElseThrow();
      assertTrue(
          run(
              () ->
                  store.tx(
                      () ->
                          runtime.receipt(
                              original,
                              stopDelivery,
                              ack(stopDelivery.intent()).setExecutionTreeStopped(true).build()))));
      for (boolean phase : List.of(false, true)) {
        var next = run(() -> runtime.pendingEmptyPoolRecovery(original)).orElseThrow();
        assertEquals(phase, next.getCommit());
        assertTrue(
            run(
                () ->
                    runtime.acceptEmptyPoolRecovery(
                        original,
                        next,
                        EmptySharedPoolRecoveryReceipt.newBuilder().setIntent(next).build())));
      }
      var reprepare = command(operation);
      assertTrue(reprepare.getBinding().getEpoch() > current.binding().getEpoch());
      assertTrue(run(() -> service.confirmInitial(ack(reprepare).setWorkspaceEmpty(true).build())));
      var latest = run(() -> admin.progress(batch));
      assertEquals(
          "awaiting-entry",
          ((List<Map<String, Object>>) latest.body().get("members"))
              .getFirst()
              .get("legacyPurgeState"));
      assertTrue(
          run(() -> store.tx(() -> deliveries.claim(original, session, Set.of(), true))).isEmpty());
      assertThrows(
          auriga.common.error.AurigaException.class,
          () ->
              run(
                  () ->
                      admin.confirmLegacyPurge(
                          actor,
                          session,
                          batch,
                          operation,
                          id,
                          "pre-recovery-ticket",
                          latest.etag())));
      servedPages.add(saveMemberOpen(member, reprepare.getBinding()));
      run(
          () ->
              admin.confirmLegacyPurge(
                  actor, session, batch, operation, id, "after-recovery-entry", latest.etag()));
    }
    assertTrue(
        run(() -> store.tx(() -> deliveries.claim(original, session, Set.of(), false))).isEmpty());
    assertEquals(
        1, run(() -> store.tx(() -> deliveries.claim(original, session, Set.of(), true))).size());
    var jobs = legacyDeleteJobs(id);
    assertEquals(1, jobs.size());
    var job = jobs.getFirst();
    assertEquals(original, job.get("node_id"));
    assertEquals(3, ((Number) job.get("generation")).intValue());
    assertEquals(false, job.get("done"));
    var deletion = DeleteInstance.parseFrom((byte[]) job.get("command"));
    assertEquals(id.toString(), deletion.getInstanceId());
    assertEquals(3, deletion.getGeneration());
    assertTrue(deletion.getPurgeData());
    var deleting = legacyDeleteState(id);
    assertEquals(true, deleting.get("deleted"));
    assertEquals("deleting", deleting.get("phase"));
    assertEquals(false, deleting.get("deletion_event_sent"));
    assertEquals(unrelatedBefore, instanceSnapshot(unrelated));
    assertTrue(legacyDeleteJobs(unrelated).isEmpty());
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        """
        UPDATE instance SET phase='absent', observed_generation=generation-1,deletion_event_sent=true
        WHERE tenant_id=? AND id=?
        """,
                        tenant,
                        id)));
    run(
        () -> {
          service.recover();
          return null;
        });
    assertEquals("running", run(() -> admin.progress(batch)).body().get("state"));
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "UPDATE instance SET observed_generation=generation WHERE tenant_id=? AND id=?",
                        tenant,
                        id)));
    run(
        () -> {
          service.recover();
          return null;
        });
    assertPlanState(admin, batch, "completed");
  }

  private void assertPlanState(
      auriga.workspace.app.SharedDshAdmin admin, UUID plan, String expected) {
    assertEquals(expected, run(() -> admin.progress(plan)).body().get("state"));
    assertEquals(expected, run(() -> admin.plan(plan)).body().get("state"));
    var items = (List<Map<String, Object>>) run(admin::plans).body().get("items");
    assertEquals(
        expected,
        items.stream()
            .filter(x -> plan.toString().equals(x.get("planId").toString()))
            .findFirst()
            .orElseThrow()
            .get("state"));
  }

  private void verifyLegacyRollbackState(
      boolean invokeBaseline, UUID member, UUID node, UUID operation, String phase)
      throws Exception {
    assertEquals("succeeded", op(operation).get("state"));
    var snapshot =
        (java.util.function.Supplier<Map<String, Object>>)
            () ->
                run(
                    () ->
                        store.tx(
                            () ->
                                store.one(
                                    """
        SELECT p.state,p.epoch,p.revision,p.auth_generation,q.phase,o.state AS placement_operation
        FROM shared_dsh_legacy_purge q JOIN shared_dsh_operation o ON q.tenant_id=o.tenant_id AND q.operation_id=o.id
        JOIN shared_dsh_placement p ON p.tenant_id=o.tenant_id AND p.id=o.placement_id
        WHERE q.tenant_id=? AND q.operation_id=? AND p.member_id=?
        """,
                                    tenant,
                                    operation,
                                    member)));
    var before = snapshot.get();
    assertEquals(phase, before.get("phase"));
    if (invokeBaseline) {
      run(
          () -> {
            RollbackWorkspaceTick.run(
                System.getenv("AURIGA_COMPAT_WORKSPACE_CLASSES"),
                store,
                inputs,
                clock,
                node,
                session,
                actor,
                member,
                ((Number) before.get("revision")).longValue(),
                "ready".equals(before.get("state")));
            return null;
          });
      assertEquals(before, snapshot.get());
    }
  }

  private UUID saveMemberOpen(UUID member, SharedDshBinding binding) {
    UUID ticket = UUID.randomUUID();
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        """
      INSERT INTO shared_dsh_open(tenant_id,member_id,idempotency_key,session_id,jti,binding,created_at,auth_generation)
      VALUES(?,?,?,?,?,?,?,(SELECT auth_generation FROM shared_dsh_placement WHERE tenant_id=? AND member_id=?))
      """,
                        tenant,
                        member,
                        ticket.toString(),
                        session,
                        ticket,
                        binding.toByteArray(),
                        seconds,
                        tenant,
                        member)));
    return ticket;
  }

  private Map<String, Object> legacyDeleteState(UUID instance) {
    return run(
        () ->
            store.tx(
                () ->
                    store.one(
                        "SELECT deleted,phase,deletion_event_sent FROM instance WHERE tenant_id=? AND id=?",
                        tenant,
                        instance)));
  }

  private List<Map<String, Object>> legacyDeleteJobs(UUID instance) {
    return run(
        () ->
            store.tx(
                () ->
                    store.jdbc.queryForList(
                        "SELECT j.generation,j.command,j.done,i.node_id FROM workspace_job j JOIN instance i ON i.tenant_id=j.tenant_id AND i.id=j.instance_id WHERE j.tenant_id=? AND j.instance_id=? AND j.kind IN ('delete','legacy-purge')",
                        tenant,
                        instance)));
  }

  @Test
  void maintenanceChoiceCannotBeChangedOrTargetForeignLegacyInstance() {
    UUID member = UUID.randomUUID(), id = legacy(member), batch = UUID.randomUUID();
    run(
        () -> {
          maintenance()
              .plan(
                  actor,
                  session,
                  batch,
                  1000,
                  List.of(new auriga.workspace.app.SharedDshMaintenance.Choice(member, id, true)));
          return null;
        });
    assertThrows(
        RuntimeException.class,
        () ->
            run(
                () -> {
                  maintenance()
                      .plan(
                          actor,
                          session,
                          batch,
                          1000,
                          List.of(
                              new auriga.workspace.app.SharedDshMaintenance.Choice(
                                  member, id, false)));
                  return null;
                }));
    UUID stranger = UUID.randomUUID();
    assertThrows(
        RuntimeException.class,
        () ->
            run(
                () -> {
                  maintenance()
                      .plan(
                          actor,
                          session,
                          UUID.randomUUID(),
                          1000,
                          List.of(
                              new auriga.workspace.app.SharedDshMaintenance.Choice(
                                  stranger, id, false)));
                  return null;
                }));
    disabled.add(member);
    assertEquals(
        "blocked", run(() -> maintenance().start(actor, session, batch)).getFirst().state());
    assertFalse(run(() -> store.tx(() -> (Boolean) store.instance(id).get("shared_rebuild_hold"))));
  }

  @Test
  void ticketIdempotencyExpiresAndConsumedOrRevokedTicketsAreNeverReissued() throws Exception {
    UUID member = UUID.randomUUID();
    ready(member);
    var pair = java.security.KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
    var consumed = new HashSet<UUID>();
    var entry =
        new auriga.workspace.app.SharedDshTickets.Entry() {
          public java.net.URI exchangeUrl(SharedDshBinding b) {
            return java.net.URI.create(
                "https://127.0.0.1/i/" + b.getPhysicalInstanceId() + "/_auriga/placement-ticket");
          }

          public boolean consumed(UUID jti) {
            return consumed.contains(jti);
          }
        };
    var tickets =
        new auriga.workspace.app.SharedDshTickets(
            store, service, entry, clock, "test", pair.getPrivate());
    var first = run(() -> tickets.open(member, session, "open-key"));
    assertEquals(first, run(() -> tickets.open(member, session, "open-key")));
    var json = tools.jackson.databind.json.JsonMapper.builder().build();
    var claims = json.readTree(Base64.getUrlDecoder().decode(first.ticket().split("\\.")[1]));
    consumed.add(UUID.fromString(claims.get("jti").asText()));
    assertThrows(
        RuntimeException.class, () -> run(() -> tickets.open(member, session, "open-key")));
    var second = run(() -> tickets.open(member, session, "new-key"));
    assertNotEquals(first.ticket(), second.ticket());
    seconds += 60;
    assertThrows(RuntimeException.class, () -> run(() -> tickets.open(member, session, "new-key")));
    change(member, "dedicated", "revoke-open");
    assertThrows(
        RuntimeException.class, () -> run(() -> tickets.open(member, session, "after-switch")));
  }

  @Test
  void unconfirmedStopFencesWholePoolAndSurvivesAnotherRestart() {
    UUID member = UUID.randomUUID(), sibling = UUID.randomUUID();
    ready(member);
    var other = ready(sibling);
    UUID op = change(member, "dedicated", "whole-pool");
    seconds += 30;
    run(
        () -> {
          service.recover();
          return null;
        });
    assertEquals("blocked", run(() -> service.switchView(op)).getState().getValue());
    assertEquals("stop-unconfirmed", run(() -> service.switchView(op)).getFailureCode().getValue());
    assertThrows(
        RuntimeException.class,
        () ->
            run(
                () ->
                    service.resolve(
                        sibling, UUID.fromString(other.binding().getPlacementId()), session)));
    var current = run(() -> service.current(sibling, session));
    assertTrue(current.binding().getEpoch() > other.binding().getEpoch());
    service = new SharedDshPlacements(store, inputs, b -> probe, clock);
    run(
        () -> {
          service.recover();
          return null;
        });
    assertFalse(run(() -> service.receipt(ack(command(op)).setOutcome("unconfirmed").build())));
    assertEquals("blocked", run(() -> service.switchView(op)).getState().getValue());
    assertThrows(RuntimeException.class, () -> run(() -> service.commit(op)));
  }

  @Test
  void foreignParentAndRevokedGenerationDoNotRegisterOrCommit() {
    UUID a = UUID.randomUUID(), b = UUID.randomUUID();
    var p = ready(a);
    var q = ready(b);
    var parent = sessionBinding(p, UUID.randomUUID());
    run(() -> service.register(parent, ""));
    var child = sessionBinding(q, UUID.randomUUID());
    assertThrows(
        RuntimeException.class, () -> run(() -> service.register(child, parent.getSessionId())));
    UUID op = change(a, "dedicated", "revoked-switch");
    var current = run(() -> service.current(a, session));
    run(
        () ->
            service.revoke(
                SharedDshRevocation.newBuilder()
                    .setSchemaVersion(1)
                    .setTenantId(tenant.toString())
                    .setMemberId(a.toString())
                    .setPlacementId(current.binding().getPlacementId())
                    .setEpoch(current.binding().getEpoch())
                    .setRevision(current.binding().getRevision())
                    .setAuthGeneration(current.authGeneration())
                    .setReason("member-disabled")
                    .setRevokedAt(seconds)
                    .build()));
    assertFalse(run(() -> service.receipt(ack(command(op)).build())));
    assertTrue(
        run(() -> service.current(a, session)).binding().getEpoch() > current.binding().getEpoch());
    assertThrows(RuntimeException.class, () -> run(() -> service.register(parent, "")));
  }

  Map<String, Object> op(UUID id) {
    return run(
        () ->
            store.tx(
                () ->
                    store.one(
                        "SELECT * FROM shared_dsh_operation WHERE tenant_id=? AND id=?",
                        tenant,
                        id)));
  }

  Map<String, Object> poolRow(String id) {
    return run(
        () ->
            store.tx(
                () ->
                    store.one(
                        "SELECT * FROM shared_dsh_pool WHERE tenant_id=? AND id=?",
                        tenant,
                        UUID.fromString(id))));
  }

  void revokeMember(UUID member, String reason) {
    var p = run(() -> service.current(member, session));
    var b = p.binding();
    run(
        () ->
            service.revoke(
                SharedDshRevocation.newBuilder()
                    .setSchemaVersion(1)
                    .setTenantId(tenant.toString())
                    .setMemberId(member.toString())
                    .setPlacementId(b.getPlacementId())
                    .setEpoch(b.getEpoch())
                    .setRevision(b.getRevision())
                    .setAuthGeneration(p.authGeneration())
                    .setReason(reason)
                    .setRevokedAt(seconds)
                    .build()));
  }

  void confirmPending(UUID member) {
    var p = run(() -> service.current(member, session));
    assertEquals("pending", p.state());
    var i =
        auriga.workspace.domain.SharedDshPolicy.intent(
            p.binding().getPlacementId(), p.binding(), "prepare-empty");
    assertTrue(run(() -> service.confirmInitial(ack(i).setWorkspaceEmpty(true).build())));
  }

  void finishRecovery(UUID id) throws Exception {
    run(
        () -> {
          service.retryRecovery(id);
          return null;
        });
    for (int n = 0; n < 9; n++) {
      var row = op(id);
      if (row.get("recovery_stage").equals("probe")) {
        assertTrue(run(() -> service.commitRecovery(id)));
        return;
      }
      var i = SharedDshRuntimeIntent.parseFrom((byte[]) row.get("recovery_intent"));
      var r = ack(i);
      switch (i.getAction()) {
        case "stop-pool" -> r.setExecutionTreeStopped(true);
        case "discard-sessions" -> r.setSessionsDiscarded(true);
        case "archive-reset" ->
            r.setWorkspaceEmpty(true)
                .setArchiveId(UUID.randomUUID().toString())
                .setArchiveExpiresAt(seconds + 2592000);
        case "prepare-empty" -> r.setWorkspaceEmpty(true);
        default -> {}
      }
      assertTrue(run(() -> service.receipt(r.build())), row.get("recovery_stage").toString());
      assertFalse(run(() -> service.receipt(r.build())));
    }
    fail("No rollback completion");
  }

  @Test
  void logoutAndCredentialRecoveryCanOpenAgainWithoutRestoringOldGeneration() {
    UUID member = UUID.randomUUID();
    var old = ready(member);
    var registered = sessionBinding(old, UUID.randomUUID());
    run(() -> service.register(registered, ""));
    revokeMember(member, "logout");
    var reopened = allocate(member);
    assertEquals("ready", reopened.state());
    assertTrue(reopened.binding().getEpoch() > old.binding().getEpoch());
    assertThrows(
        auriga.common.error.AurigaException.class,
        () -> run(() -> service.resolveSession(UUID.fromString(registered.getSessionId()))));
    revokeMember(member, "credential-invalid");
    assertEquals("pending", allocate(member).state());
    confirmPending(member);
    assertEquals(
        "ready",
        run(() ->
                service.resolve(
                    member, UUID.fromString(old.binding().getPlacementId()), UUID.randomUUID()))
            .state());
  }

  @Test
  void wholePoolStopReceiptRecoversSiblingOnlyThroughFreshPreparation() {
    UUID a = UUID.randomUUID(), b = UUID.randomUUID();
    var source = ready(a);
    var sibling = ready(b);
    UUID id = change(a, "dedicated", "stop-recover");
    seconds += 30;
    run(
        () -> {
          service.recover();
          return null;
        });
    var stop = command(id);
    assertFalse(run(() -> service.receipt(ack(stop).build())));
    assertEquals("blocked", poolRow(source.binding().getPhysicalInstanceId()).get("state"));
    assertTrue(run(() -> service.receipt(ack(stop).setExecutionTreeStopped(true).build())));
    finish(id);
    var current = run(() -> service.current(b, session));
    assertEquals("unavailable", current.state());
    assertTrue(current.binding().getEpoch() > sibling.binding().getEpoch());
    assertThrows(
        auriga.common.error.AurigaException.class,
        () ->
            run(
                () ->
                    service.resolve(
                        b, UUID.fromString(current.binding().getPlacementId()), session)));
  }

  @ParameterizedTest
  @ValueSource(strings = {"normal", "superseded", "expired"})
  void emptyPoolRecoveryRequiresFreshStopAndTwoBoundNodeAcknowledgements(String outcome)
      throws Exception {
    UUID member = UUID.randomUUID(), owner = UUID.randomUUID();
    var old = allocate(member);
    var oldBinding = old.binding();
    UUID pool = UUID.fromString(oldBinding.getPhysicalInstanceId());
    var hello =
        Hello.newBuilder()
            .setOs("linux")
            .addDrivers(RuntimeKind.RUNTIME_KIND_DOCKER)
            .putLabels(SharedDshNodeRuntime.CAPABILITY, SharedDshNodeRuntime.PREPARATION)
            .putLabels(SharedDshNodeRuntime.PROCESS_CAPABILITY, SharedDshNodeRuntime.PROCESS)
            .putLabels("auriga.empty-shared-pool-recovery", "fenced-v1")
            .build();
    run(
        () ->
            store.tx(
                () -> {
                  store.jdbc.update(
                      """
          INSERT INTO node(id,tenant_id,name,hostname,os,arch,agent_version,sealing_key,certificate_serial,
            certificate_expires_at,joined_at,schedulable,hello)
          VALUES(?,?,'test','example.com','linux','amd64','test',?,?,now()+interval '1 day',now(),true,?)
          """,
                      owner,
                      tenant,
                      new byte[32],
                      owner.toString(),
                      hello.toByteArray());
                  return store.jdbc.update(
                      "INSERT INTO shared_dsh_pool_node(tenant_id,pool_id,node_id) VALUES(?,?,?)",
                      tenant,
                      pool,
                      owner);
                }));
    var admin = admin();
    var requested = run(() -> admin.recoverEmptyPool(actor, session, pool, "recover-one"));
    UUID stop = (UUID) requested.body().get("stopId");
    browserPrincipalPresent =
        false; // NodeControl has a node identity, never the browser principal.
    var runtime = new SharedDshNodeRuntime(store, service);
    assertTrue(run(() -> runtime.pendingEmptyPoolRecovery(owner)).isEmpty());
    var delivery =
        run(() -> store.tx(() -> runtime.pending(owner, null))).deliveries().stream()
            .filter(d -> d.intent().getOperationId().equals(stop.toString()))
            .findFirst()
            .orElseThrow();
    assertEquals(oldBinding, delivery.intent().getBinding());
    assertTrue(
        run(
            () ->
                store.tx(
                    () ->
                        runtime.receipt(
                            owner,
                            delivery,
                            ack(delivery.intent()).setExecutionTreeStopped(true).build()))));
    var prepare = run(() -> runtime.pendingEmptyPoolRecovery(owner)).orElseThrow();
    assertFalse(prepare.getCommit());
    var candidate = prepare.getCandidates(0).getBinding();
    assertEquals(oldBinding.getEpoch() + 2, candidate.getEpoch());
    assertEquals(prepare.getCandidates(0), run(() -> service.resourceView(candidate)));
    assertEquals("unavailable", run(() -> service.current(member, session)).state());
    var prepared = EmptySharedPoolRecoveryReceipt.newBuilder().setIntent(prepare).build();
    if (!outcome.equals("normal")) {
      if (outcome.equals("expired")) seconds += 1801;
      else
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.update(
                            "UPDATE shared_dsh_placement SET auth_generation=auth_generation+1 WHERE tenant_id=? AND member_id=?",
                            tenant,
                            member)));
      assertTrue(run(() -> runtime.pendingEmptyPoolRecovery(owner)).isEmpty());
      assertEquals(
          outcome,
          run(
              () ->
                  store.tx(
                      () ->
                          store.jdbc.queryForObject(
                              "SELECT state FROM shared_dsh_empty_pool_recovery WHERE tenant_id=? AND stop_id=?",
                              String.class,
                              tenant,
                              stop))));
      assertFalse(run(() -> runtime.acceptEmptyPoolRecovery(owner, prepare, prepared)));
      browserPrincipalPresent = true;
      var retry = run(() -> admin.recoverEmptyPool(actor, session, pool, "recovery-retry"));
      assertNotEquals(stop, retry.body().get("stopId"));
      return;
    }
    assertFalse(run(() -> runtime.acceptEmptyPoolRecovery(UUID.randomUUID(), prepare, prepared)));
    assertTrue(run(() -> runtime.acceptEmptyPoolRecovery(owner, prepare, prepared)));
    var commit = run(() -> runtime.pendingEmptyPoolRecovery(owner)).orElseThrow();
    assertTrue(commit.getCommit());
    assertFalse(run(() -> runtime.acceptEmptyPoolRecovery(owner, commit, prepared)));
    assertEquals("blocked", poolRow(pool.toString()).get("state"));
    assertTrue(
        run(
            () ->
                runtime.acceptEmptyPoolRecovery(
                    owner,
                    commit,
                    EmptySharedPoolRecoveryReceipt.newBuilder().setIntent(commit).build())));
    assertTrue(run(() -> runtime.pendingEmptyPoolRecovery(owner)).isEmpty());
    assertEquals("pending", run(() -> service.current(member, session)).state());
    var initial =
        auriga.workspace.domain.SharedDshPolicy.intent(
            candidate.getPlacementId(), candidate, "prepare-empty");
    assertEquals(candidate, initial.getBinding());
    assertTrue(run(() -> service.confirmInitial(ack(initial).setWorkspaceEmpty(true).build())));
    assertEquals("ready", run(() -> service.current(member, session)).state());
  }

  @Test
  void guardianStopIdAndReceiptPersistAcrossRestartAndRequireRenewedResources() throws Exception {
    UUID member = UUID.randomUUID();
    var p = ready(member);
    var sessionId = UUID.randomUUID();
    var old = run(() -> service.register(sessionBinding(p, sessionId), ""));
    var view = run(() -> service.resourceView(p.binding()));
    run(
        () ->
            service.reportResource(
                SharedDshResourceReport.newBuilder()
                    .setSchemaVersion(1)
                    .setBinding(p.binding())
                    .setViewId(view.getViewId())
                    .setStatus("rejected")
                    .setReason("cleanup-unconfirmed")
                    .setObservedAt(seconds)
                    .build()));
    var stop =
        run(
            () ->
                store.tx(
                    () ->
                        store.one("SELECT * FROM shared_dsh_pool_stop WHERE tenant_id=?", tenant)));
    assertEquals("credential-stop-unconfirmed", stop.get("reason"));
    UUID physicalPool = UUID.fromString(p.binding().getPhysicalInstanceId());
    UUID stopId = (UUID) stop.get("id");
    UUID owner = UUID.randomUUID();
    run(
        () ->
            store.tx(
                () -> {
                  store.jdbc.update(
                      "INSERT INTO node(id,tenant_id,name,hostname,os,arch,agent_version,sealing_key,certificate_serial,certificate_expires_at,joined_at,schedulable) VALUES(?,?,'test','example.com','linux','amd64','test',?,?,now()+interval '1 day',now(),true)",
                      owner,
                      tenant,
                      new byte[32],
                      owner.toString());
                  return store.jdbc.update(
                      "INSERT INTO shared_dsh_pool_node(tenant_id,pool_id,node_id) VALUES(?,?,?)",
                      tenant,
                      physicalPool,
                      owner);
                }));
    assertThrows(
        auriga.common.error.AurigaException.class,
        () -> run(() -> service.requestStoppedPoolRecovery(actor, session, physicalPool, stopId)));
    var intent = SharedDshRuntimeIntent.parseFrom((byte[]) stop.get("intent"));
    service = new SharedDshPlacements(store, inputs, b -> probe, clock);
    assertTrue(run(() -> service.receipt(ack(intent).setExecutionTreeStopped(true).build())));
    assertFalse(run(() -> service.receipt(ack(intent).setExecutionTreeStopped(true).build())));
    assertThrows(
        auriga.common.error.AurigaException.class,
        () ->
            run(
                () ->
                    service.requestStoppedPoolRecovery(
                        actor, session, physicalPool, UUID.randomUUID())));
    var recovery =
        run(() -> service.requestStoppedPoolRecovery(actor, session, physicalPool, stopId));
    service = new SharedDshPlacements(store, inputs, b -> probe, clock);
    assertEquals(
        recovery,
        run(() -> service.requestStoppedPoolRecovery(actor, session, physicalPool, stopId)));
    run(
        () -> {
          service.recover();
          return null;
        });
    assertTrue(run(() -> service.stoppedPoolRecoveryIsCurrent(recovery, owner)));
    assertFalse(run(() -> service.stoppedPoolRecoveryIsCurrent(recovery, UUID.randomUUID())));
    revokeMember(member, "logout");
    assertFalse(run(() -> service.stoppedPoolRecoveryIsCurrent(recovery, owner)));
    var blocked = allocate(member);
    assertEquals("unavailable", blocked.state());
    assertEquals("blocked", poolRow(p.binding().getPhysicalInstanceId()).get("state"));
    assertThrows(RuntimeException.class, () -> run(() -> service.resolveSession(sessionId)));
    assertThrows(
        RuntimeException.class,
        () -> run(() -> service.register(sessionBinding(blocked, sessionId), "")));
    var fresh = sessionBinding(blocked, UUID.randomUUID());
    assertThrows(RuntimeException.class, () -> run(() -> service.register(fresh, "")));
    UUID pool = UUID.fromString(old.getPhysicalInstanceId());
    UUID currentLogin = UUID.randomUUID();
    expiredSessions.add(session);
    run(
        () -> {
          service.requireRetiredHistoryOwner(member, currentLogin, pool, sessionId);
          return null;
        });
    for (var target :
        List.of(
            List.of(UUID.randomUUID(), currentLogin, pool, sessionId),
            List.of(member, session, pool, sessionId),
            List.of(member, currentLogin, UUID.randomUUID(), sessionId),
            List.of(member, currentLogin, pool, UUID.fromString(fresh.getSessionId())))) {
      assertThrows(
          auriga.common.error.AurigaException.class,
          () ->
              run(
                  () -> {
                    service.requireRetiredHistoryOwner(
                        target.get(0), target.get(1), target.get(2), target.get(3));
                    return null;
                  }));
    }
    assertEquals(
        old,
        SharedDshSessionBinding.parseFrom(
            run(
                () ->
                    store.tx(
                        () ->
                            store.jdbc.queryForObject(
                                "SELECT binding FROM shared_dsh_retired_session WHERE id=?",
                                byte[].class,
                                sessionId)))));
    assertTrue(
        TenantContext.call(
                UUID.randomUUID(),
                () ->
                    store.tx(
                        () ->
                            store.jdbc.queryForList(
                                "SELECT id FROM shared_dsh_retired_session WHERE id=?", sessionId)))
            .isEmpty());
  }

  @Test
  void revokedSwitchFailsReleasesInflightSlotAndRollsBackWithHigherEpoch() throws Exception {
    UUID member = UUID.randomUUID();
    var old = ready(member);
    UUID id = change(member, "dedicated", "interrupted");
    var stale = command(id);
    revokeMember(member, "member-disabled");
    assertEquals("failed", op(id).get("state"));
    assertEquals("revoked", op(id).get("failure_code"));
    seconds += 31;
    run(
        () -> {
          service.recover();
          return null;
        });
    assertEquals(
        0L,
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForObject(
                            "SELECT count(*) FROM shared_dsh_pool_stop WHERE tenant_id=?",
                            Long.class,
                            tenant))));
    assertFalse(run(() -> service.receipt(ack(stale).build())));
    finishRecovery(id);
    assertEquals("failed", op(id).get("state"));
    assertEquals(false, op(id).get("recovery_pending"));
    var recovered = allocate(member);
    assertEquals("ready", recovered.state());
    assertEquals(old.binding().getMode(), recovered.binding().getMode());
    assertTrue(recovered.binding().getEpoch() > old.binding().getEpoch() + 1);
    assertNotNull(change(member, "dedicated", "retry-after-rollback"));
  }

  @Test
  void failedTargetRollsBackToEmptySourceModeAndEmitsAuditableContractEvents() throws Exception {
    UUID member = UUID.randomUUID();
    ready(member);
    UUID id = change(member, "dedicated", "failed-target");
    for (int n = 0; n < 3; n++) {
      var i = command(id);
      var r = ack(i);
      if (i.getAction().equals("discard-sessions")) r.setSessionsDiscarded(true);
      if (i.getAction().equals("archive-reset"))
        r.setWorkspaceEmpty(true)
            .setArchiveId(UUID.randomUUID().toString())
            .setArchiveExpiresAt(seconds + 2592000);
      assertTrue(run(() -> service.receipt(r.build())));
    }
    var prepare = command(id);
    assertEquals("prepare-empty", prepare.getAction());
    assertTrue(run(() -> service.receipt(ack(prepare).setOutcome("unconfirmed").build())));
    assertEquals("failed", op(id).get("state"));
    finishRecovery(id);
    assertEquals(
        "shared",
        auriga.workspace.domain.SharedDshPolicy.mode(allocate(member).binding().getMode()));
    var rows =
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForList(
                            "SELECT * FROM shared_dsh_outbox WHERE tenant_id=? AND"
                                + " kind='placement.switch_failed'",
                            tenant)));
    assertFalse(rows.isEmpty());
    var data =
        auriga.workspace.app.WorkspaceService.JSON.readTree(
            (byte[]) rows.getFirst().get("payload"));
    assertEquals(id.toString(), data.get("operationId").asText());
    assertEquals("prepare-failed", data.get("failureCode").asText());
    var audit =
        run(
            () ->
                store.tx(
                    () ->
                        store.one(
                            "SELECT * FROM shared_dsh_audit WHERE tenant_id=? AND operation_id=?"
                                + " AND result='accepted'",
                            tenant,
                            id)));
    var body = auriga.workspace.app.WorkspaceService.JSON.readTree(audit.get("payload").toString());
    assertPublicEventsConform();
    assertEquals("test", body.get("reason").asText());
    assertEquals(session.toString(), body.get("stepUpRef").asText());
  }

  @Test
  void dedicatedSourceCannotCommitUntilExecutionTreeStopsAndPoolRetires() {
    UUID member = UUID.randomUUID();
    ready(member);
    finish(change(member, "dedicated", "first"));
    var before = allocate(member);
    UUID id = change(member, "shared", "second");
    assertTrue(run(() -> service.receipt(ack(command(id)).build())));
    assertEquals("stop-pool", command(id).getAction());
    var error =
        assertThrows(
            auriga.common.error.AurigaException.class, () -> run(() -> service.commit(id)));
    assertEquals("shared.stop_unconfirmed", error.errorCode().code());
    assertFalse(run(() -> service.receipt(ack(command(id)).build())));
    assertTrue(run(() -> service.receipt(ack(command(id)).setExecutionTreeStopped(true).build())));
    assertEquals("retired", poolRow(before.binding().getPhysicalInstanceId()).get("state"));
    finish(id);
    assertEquals(
        "shared",
        auriga.workspace.domain.SharedDshPolicy.mode(allocate(member).binding().getMode()));
    var success =
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForList(
                            "SELECT payload FROM shared_dsh_outbox WHERE tenant_id=? AND"
                                + " kind='placement.switched' ORDER BY created_at,id",
                            tenant)));
    var data =
        auriga.workspace.app.WorkspaceService.JSON.readTree(
            (byte[]) success.getLast().get("payload"));
    for (String field :
        List.of(
            "operationId",
            "memberId",
            "placementId",
            "fromMode",
            "targetMode",
            "epoch",
            "revision",
            "sessionsDiscarded",
            "actorId")) assertTrue(data.has(field));
    assertFalse(data.has("failureCode"));
    assertTrue(data.get("sessionsDiscarded").asBoolean());
  }

  @Test
  void errorsDistinguishWrongBindingRevokedEpochAndUnconfirmedStop() {
    UUID member = UUID.randomUUID();
    var p = ready(member);
    var wrong =
        sessionBinding(p, UUID.randomUUID()).toBuilder()
            .setPhysicalInstanceId(UUID.randomUUID().toString())
            .build();
    assertEquals(
        "shared.binding_mismatch",
        assertThrows(
                auriga.common.error.AurigaException.class,
                () -> run(() -> service.register(wrong, "")))
            .errorCode()
            .code());
    var old = sessionBinding(p, UUID.randomUUID());
    run(() -> service.register(old, ""));
    revokeMember(member, "logout");
    assertEquals(
        "shared.revoked",
        assertThrows(
                auriga.common.error.AurigaException.class,
                () -> run(() -> service.resolveSession(UUID.fromString(old.getSessionId()))))
            .errorCode()
            .code());
  }

  @Test
  void maintenanceProgressIsIndependentAndDeletedLegacyDoesNotBlockOtherMembers() {
    UUID a = UUID.randomUUID(), b = UUID.randomUUID(), batch = UUID.randomUUID();
    UUID ia = legacy(a), ib = legacy(b);
    run(
        () -> {
          maintenance()
              .plan(
                  actor,
                  session,
                  batch,
                  seconds,
                  List.of(
                      new auriga.workspace.app.SharedDshMaintenance.Choice(a, ia, false),
                      new auriga.workspace.app.SharedDshMaintenance.Choice(b, ib, true)));
          return null;
        });
    run(
        () ->
            store.tx(
                () ->
                    store.jdbc.update(
                        "UPDATE instance SET deleted=true WHERE tenant_id=? AND id=?",
                        tenant,
                        ia)));
    var progress = run(() -> maintenance().start(actor, session, batch));
    var failed = progress.stream().filter(p -> p.member().equals(a)).findFirst().orElseThrow();
    assertEquals("blocked", failed.state());
    assertEquals("common.not_found", failed.failureCode());
    var active = progress.stream().filter(p -> p.member().equals(b)).findFirst().orElseThrow();
    assertNotNull(active.operation());
    finish(active.operation());
    assertEquals(
        1,
        run(() -> maintenance().progress(actor, session, batch)).stream()
            .filter(p -> p.state().equals("succeeded"))
            .count());
    assertEquals(
        false,
        run(
            () ->
                store.tx(
                    () ->
                        store
                            .one("SELECT * FROM instance WHERE tenant_id=? AND id=?", tenant, ib)
                            .get("deletion_event_sent"))));
  }

  @Test
  void expiredResourceKeepsPoolBlockedAfterProofUntilLeaseIsRevalidated() throws Exception {
    UUID member = UUID.randomUUID();
    var p = ready(member);
    var v = run(() -> service.resourceView(p.binding()));
    run(
        () ->
            service.reportResource(
                SharedDshResourceReport.newBuilder()
                    .setSchemaVersion(1)
                    .setBinding(p.binding())
                    .setViewId(v.getViewId())
                    .setStatus("rejected")
                    .setReason("expired")
                    .setObservedAt(seconds)
                    .build()));
    var stop =
        run(
            () ->
                store.tx(
                    () ->
                        store.one("SELECT * FROM shared_dsh_pool_stop WHERE tenant_id=?", tenant)));
    var i = SharedDshRuntimeIntent.parseFrom((byte[]) stop.get("intent"));
    expiredResources = true;
    assertTrue(run(() -> service.receipt(ack(i).setExecutionTreeStopped(true).build())));
    assertEquals("blocked", poolRow(p.binding().getPhysicalInstanceId()).get("state"));
    expiredResources = false;
    run(
        () -> {
          service.recover();
          return null;
        });
    assertEquals("unavailable", allocate(member).state());
  }

  @Test
  void anotherRevocationDuringRollbackRejectsPreviouslyPreparedAckAndCanRetry() throws Exception {
    UUID member = UUID.randomUUID();
    ready(member);
    UUID id = change(member, "dedicated", "twice");
    revokeMember(member, "logout");
    run(
        () -> {
          service.retryRecovery(id);
          return null;
        });
    var prior = SharedDshRuntimeIntent.parseFrom((byte[]) op(id).get("recovery_intent"));
    revokeMember(member, "credential-invalid");
    assertFalse(run(() -> service.receipt(ack(prior).build())));
    finishRecovery(id);
    assertEquals("ready", allocate(member).state());
  }

  void assertPublicEventsConform() throws Exception {
    var data =
        run(
            () ->
                store.tx(
                    () ->
                        store.jdbc.queryForList(
                            "SELECT kind,payload FROM shared_dsh_outbox WHERE tenant_id=? AND"
                                + " kind<>'runtime'",
                            tenant)));
    var values = new ArrayList<Map<String, Object>>();
    for (var row : data)
      values.add(
          Map.of(
              "kind",
              row.get("kind"),
              "data",
              auriga.workspace.app.WorkspaceService.JSON.readTree((byte[]) row.get("payload"))));
    var root = java.nio.file.Path.of("").toAbsolutePath();
    while (!java.nio.file.Files.exists(root.resolve("contracts/shared-dsh/ports.mjs")))
      root = root.getParent();
    String node =
        root.resolve(
                "services/contracts/target/node/"
                    + (System.getProperty("os.name").startsWith("Windows") ? "node.exe" : "node"))
            .toString();
    String js =
        "import {validate} from './contracts/shared-dsh/ports.mjs';import {readFileSync} from"
            + " 'node:fs';import Ajv from"
            + " './services/contracts/node_modules/ajv/dist/2020.js';import formats from"
            + " './services/contracts/node_modules/ajv-formats/dist/index.js';const ajv=new"
            + " Ajv({strict:false,allErrors:true});formats(ajv);const"
            + " schema=JSON.parse(readFileSync('contracts/events/placement.schema.json','utf8'));ajv.addSchema(schema,'placement');for(const"
            + " v of JSON.parse(readFileSync(0,'utf8'))){const"
            + " type={'placement.revoked':'Revocation','placement.resource_reported':'ResourceReport','placement.guardian_impact':'GuardianImpact'}[v.kind];if(type)validate(type,v.data);else{const"
            + " def=v.kind==='placement.switched'?'PlacementSwitched':'PlacementSwitchFailed';const"
            + " check=ajv.getSchema('placement#/$defs/'+def);if(!check(v.data))throw"
            + " Error(JSON.stringify(check.errors));}}";
    var process =
        new ProcessBuilder(node, "--input-type=module", "-e", js)
            .directory(root.toFile())
            .redirectErrorStream(true)
            .start();
    try {
      try (var stdin = process.getOutputStream()) {
        stdin.write(auriga.workspace.app.WorkspaceService.JSON.writeValueAsBytes(values));
      }
      assertTrue(process.waitFor(20, java.util.concurrent.TimeUnit.SECONDS));
      assertEquals(
          0,
          process.exitValue(),
          new String(
              process.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
    } finally {
      process.destroyForcibly();
    }
  }

  @Test
  void allPublicOutboxKindsAndPayloadsPassTheFrozenCatalogSchemas() throws Exception {
    UUID member = UUID.randomUUID();
    ready(member);
    finish(change(member, "dedicated", "schema-promote"));
    finish(change(member, "shared", "schema-demote"));
    UUID failed = change(member, "dedicated", "schema-fail");
    run(
        () -> {
          service.failOperation(failed, "prepare-failed");
          return null;
        });
    assertPublicEventsConform();
  }

  @Test
  void authorityFailureDoesNotRollBackFailedOperationOrConfirmedStop() throws Exception {
    UUID member = UUID.randomUUID();
    ready(member);
    UUID id = change(member, "dedicated", "authority-fail");
    for (int n = 0; n < 3; n++) {
      var i = command(id);
      var r = ack(i);
      if (i.getAction().equals("discard-sessions")) r.setSessionsDiscarded(true);
      if (i.getAction().equals("archive-reset"))
        r.setWorkspaceEmpty(true)
            .setArchiveId(UUID.randomUUID().toString())
            .setArchiveExpiresAt(seconds + 2592000);
      assertTrue(run(() -> service.receipt(r.build())));
    }
    var prepare = command(id);
    authorityAvailable = false;
    assertTrue(run(() -> service.receipt(ack(prepare).setOutcome("unconfirmed").build())));
    assertEquals("failed", op(id).get("state"));
    authorityAvailable = true;
    finishRecovery(id);
    var p = allocate(member);
    var v = run(() -> service.resourceView(p.binding()));
    run(
        () ->
            service.reportResource(
                SharedDshResourceReport.newBuilder()
                    .setSchemaVersion(1)
                    .setBinding(p.binding())
                    .setViewId(v.getViewId())
                    .setStatus("rejected")
                    .setReason("revoked")
                    .setObservedAt(seconds)
                    .build()));
    var pending =
        run(
            () ->
                store.tx(
                    () ->
                        store.one(
                            "SELECT * FROM shared_dsh_pool_stop WHERE tenant_id=? AND"
                                + " state='waiting'",
                            tenant)));
    var stop = SharedDshRuntimeIntent.parseFrom((byte[]) pending.get("intent"));
    authorityAvailable = false;
    assertTrue(run(() -> service.receipt(ack(stop).setExecutionTreeStopped(true).build())));
    assertEquals(
        "stopped",
        run(() ->
                store.tx(
                    () ->
                        store.one(
                            "SELECT * FROM shared_dsh_pool_stop WHERE tenant_id=? AND id=?",
                            tenant,
                            pending.get("id"))))
            .get("state"));
    authorityAvailable = true;
    run(
        () -> {
          service.recover();
          return null;
        });
    assertEquals("unavailable", allocate(member).state());
  }

  @Test
  void reconcileMarksAuthorityRevokedCommittingOperationFailedWithoutRollbackOnly() {
    UUID member = UUID.randomUUID();
    ready(member);
    UUID id = change(member, "dedicated", "disabled-at-probe");
    for (int n = 0; n < 4; n++) {
      var i = command(id);
      var r = ack(i);
      if (i.getAction().equals("discard-sessions")) r.setSessionsDiscarded(true);
      if (i.getAction().equals("archive-reset"))
        r.setWorkspaceEmpty(true)
            .setArchiveId(UUID.randomUUID().toString())
            .setArchiveExpiresAt(seconds + 2592000);
      if (i.getAction().equals("prepare-empty")) r.setWorkspaceEmpty(true);
      assertTrue(run(() -> service.receipt(r.build())));
    }
    disabled.add(member);
    run(
        () -> {
          service.recover();
          return null;
        });
    assertEquals("failed", op(id).get("state"));
    assertEquals("revoked", op(id).get("failure_code"));
  }

  @Test
  void maintenanceRollbackRetiresLegacyMetadataAfterConfirmedStops() throws Exception {
    UUID member = UUID.randomUUID(), old = legacy(member), batch = UUID.randomUUID();
    run(
        () -> {
          maintenance()
              .plan(
                  actor,
                  session,
                  batch,
                  seconds,
                  List.of(new auriga.workspace.app.SharedDshMaintenance.Choice(member, old, true)));
          return null;
        });
    UUID id = run(() -> maintenance().start(actor, session, batch)).getFirst().operation();
    run(
        () -> {
          service.failOperation(id, "prepare-failed");
          return null;
        });
    finishRecovery(id);
    var legacy =
        run(
            () ->
                store.tx(
                    () ->
                        store.one(
                            "SELECT * FROM instance WHERE tenant_id=? AND id=?", tenant, old)));
    assertEquals(true, legacy.get("deleted"));
    assertEquals(false, legacy.get("deletion_event_sent"));
    assertEquals("retired", poolRow(old.toString()).get("state"));
    assertEquals("ready", allocate(member).state());
    assertEquals("failed", op(id).get("state"));
  }
}
