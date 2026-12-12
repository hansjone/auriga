package auriga.workspace.grpc;

import static auriga.workspace.persistence.WorkspaceStore.*;

import auriga.common.context.TenantContext;
import auriga.common.error.*;
import auriga.common.grpc.GrpcErrors;
import auriga.contracts.node.v1.*;
import auriga.contracts.workspace.v1.*;
import auriga.workspace.app.*;
import auriga.workspace.domain.WorkspaceCrypto;
import auriga.workspace.persistence.NodeSessionLease;
import com.google.protobuf.Duration;
import io.grpc.*;
import io.grpc.stub.StreamObserver;
import java.security.cert.X509Certificate;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;

/** Node authentication is exclusively mTLS; intentionally separate from internal JWT gRPC. */
public final class NodeSessions implements AutoCloseable {
  public static final Context.Key<X509Certificate> PEER = Context.key("workspace-node-certificate");
  public static final Context.Key<Connection> CONNECTION = Context.key("workspace-node-connection");

  /** Set exclusively from gRPC transport attributes by the node TLS listener. */
  public record Connection(javax.net.ssl.SSLSession tls, java.net.SocketAddress remote) {
    boolean same(Connection other) {
      // TLS resumption must not let a different live socket borrow this observer's lease.
      return other != null
          && tls != null
          && remote != null
          && tls == other.tls
          && remote.equals(other.remote);
    }
  }

  private final NodeEnrollment enrollment;
  private final WorkspaceService workspace;
  private final SharedDshNodeRuntime sharedRuntime;
  private final Map<UUID, Session> sessions = new ConcurrentHashMap<>();
  private final ExecutorService notifications =
      Executors.newSingleThreadExecutor(
          Thread.ofVirtual().name("workspace-node-dispatch").factory());
  private final AtomicBoolean dispatchPending = new AtomicBoolean();

  public NodeSessions(NodeEnrollment enrollment, WorkspaceService workspace) {
    this(enrollment, workspace, null);
  }

  public NodeSessions(
      NodeEnrollment enrollment, WorkspaceService workspace, SharedDshNodeRuntime sharedRuntime) {
    this.enrollment = enrollment;
    this.workspace = workspace;
    this.sharedRuntime = sharedRuntime;
    // afterCommit still holds the caller's connection until cleanup. Never wait for another
    // connection there; one coalesced worker dispatches after the caller can return its connection.
    workspace.onChanged(
        () -> {
          if (!dispatchPending.compareAndSet(false, true)) return;
          try {
            notifications.execute(
                () -> {
                  try {
                    dispatch();
                  } finally {
                    dispatchPending.set(false);
                  }
                });
          } catch (java.util.concurrent.RejectedExecutionException e) {
            dispatchPending.set(false);
          }
        });
    workspace.onNodeRevoked(this::revoke);
  }

  public StreamObserver<SessionRequest> session(StreamObserver<SessionResponse> output) {
    try {
      return openSession(output);
    } catch (RuntimeException e) {
      output.onError(NodeGrpcServer.status(e));
      return ignored();
    }
  }

  private StreamObserver<SessionRequest> openSession(StreamObserver<SessionResponse> output) {
    X509Certificate leaf = PEER.get();
    if (leaf == null) {
      output.onError(GrpcErrors.toStatus(new AurigaException(CommonErrors.UNAUTHENTICATED)));
      return ignored();
    }
    UUID node = enrollment.identity(leaf), tenant = enrollment.store.route(node, "node");
    Session session = new Session(node, tenant, leaf, output);
    synchronized (sessions) {
      if (session.closed) return ignored();
      Session previous = sessions.remove(node);
      if (previous != null) previous.fail(new AurigaException(CommonErrors.CONFLICT));
      try {
        session.acquire();
        sessions.put(node, session);
      } catch (RuntimeException e) {
        session.fail(e);
        return ignored();
      }
    }
    return session;
  }

  /**
   * Do not expose this BindableService as a Spring bean: the JWT listener must never collect it.
   */
  public BindableService service() {
    return new NodeControlServiceGrpc.NodeControlServiceImplBase() {
      @Override
      public StreamObserver<SessionRequest> session(StreamObserver<SessionResponse> output) {
        return NodeSessions.this.session(output);
      }
    };
  }

  /** Node mTLS listener only. Never publish as a bean on the service-JWT listener. */
  public BindableService admissionService() {
    return new SharedDshServiceGrpc.SharedDshServiceImplBase() {
      @Override
      public void reserveSystemNetworkAddress(
          ReserveSystemNetworkAddressRequest request,
          StreamObserver<ReserveSystemNetworkAddressResponse> output) {
        try {
          if (!request.hasBinding() || !request.getUnknownFields().asMap().isEmpty())
            throw new AurigaException(CommonErrors.VALIDATION_FAILED);
          if (request.getAcquireLease()) {
            var lease =
                currentTaskCall(
                        null,
                        null,
                        session ->
                            sharedRuntime.acquireSystemNetworkLease(
                                session.node,
                                request.getBinding(),
                                request.getDirectoryProfileMap(),
                                request.getConfirmBootstrap()))
                    .get();
            output.onNext(
                ReserveSystemNetworkAddressResponse.newBuilder()
                    .setRealm(lease.address().realm())
                    .setNode(lease.address().node())
                    .setRole(lease.address().role())
                    .setAccessToken(lease.token())
                    .setEndpointId(lease.endpoint().toString())
                    .setRuntimeSession(lease.session().toString())
                    .setPlatformOrigin(lease.origin())
                    .setExpiresAt(lease.expiresAt())
                    .setBootstrapId(lease.bootstrapId())
                    .build());
            output.onCompleted();
            return;
          }
          var address =
              currentTaskCall(
                  null,
                  null,
                  session ->
                      sharedRuntime.reserveSystemNetworkAddress(
                          session.node, request.getBinding()));
          output.onNext(
              ReserveSystemNetworkAddressResponse.newBuilder()
                  .setRealm(address.realm())
                  .setNode(address.node())
                  .setRole(address.role())
                  .build());
          output.onCompleted();
        } catch (RuntimeException error) {
          output.onError(NodeGrpcServer.status(error));
        }
      }

      @Override
      public void admitSharedDshTask(
          AdmitSharedDshTaskRequest request, StreamObserver<AdmitSharedDshTaskResponse> output) {
        try {
          if (!request.getUnknownFields().asMap().isEmpty())
            throw new AurigaException(CommonErrors.VALIDATION_FAILED);
          currentTaskCall(
              request.getBinding(),
              request.getTaskId(),
              session -> {
                sharedRuntime.admit(
                    session.node, session.holder, request.getBinding(), request.getTaskId());
                return null;
              });
          output.onNext(
              AdmitSharedDshTaskResponse.newBuilder()
                  .setAdmitted(true)
                  .setBinding(request.getBinding())
                  .setTaskId(request.getTaskId())
                  .build());
          output.onCompleted();
        } catch (RuntimeException error) {
          output.onError(NodeGrpcServer.status(error));
        }
      }

      @Override
      public void releaseSharedDshTask(
          ReleaseSharedDshTaskRequest request,
          StreamObserver<ReleaseSharedDshTaskResponse> output) {
        try {
          if (!request.getUnknownFields().asMap().isEmpty())
            throw new AurigaException(CommonErrors.VALIDATION_FAILED);
          currentTaskCall(
              null,
              null,
              session -> {
                sharedRuntime.release(session.node, request.getBinding(), request.getTaskId());
                return null;
              });
          output.onNext(
              ReleaseSharedDshTaskResponse.newBuilder()
                  .setFenced(true)
                  .setBinding(request.getBinding())
                  .setTaskId(request.getTaskId())
                  .build());
          output.onCompleted();
        } catch (RuntimeException error) {
          output.onError(NodeGrpcServer.status(error));
        }
      }
    };
  }

  private record MemoryWaiter(String pool, CompletableFuture<Void> ready) {}

  private <T> T currentTaskCall(
      SharedDshSessionBinding binding, String task, java.util.function.Function<Session, T> work) {
    Context request = Context.current();
    long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
    var leaf = PEER.get();
    if (leaf == null) throw new AurigaException(CommonErrors.UNAUTHENTICATED);
    UUID node = enrollment.identity(leaf);
    var session = sessions.get(node);
    if (session == null || sharedRuntime == null)
      throw new AurigaException(CommonErrors.UNAVAILABLE);
    Connection connection = CONNECTION.get();
    boolean checked = false;
    for (; ; ) {
      remaining(request, until);
      if (session.closed || sessions.get(node) != session)
        throw new AurigaException(CommonErrors.UNAVAILABLE);
      MemoryWaiter waiter;
      synchronized (session) {
        requireTaskSession(session, leaf, connection);
        if (binding != null
            && session.memoryCommittedUntil.getOrDefault(binding.getPhysicalInstanceId(), 0L)
                <= workspace.clock.instant().getEpochSecond()) {
          if (!checked) {
            session.lease.guard(
                () -> {
                  sharedRuntime.validateAdmission(session.node, binding, task);
                  return null;
                });
            checked = true;
          }
          waiter = new MemoryWaiter(binding.getPhysicalInstanceId(), new CompletableFuture<>());
          session.memoryWaiters.add(waiter);
        } else {
          remaining(request, until);
          var result =
              session.lease.guard(
                  () -> {
                    remaining(request, until);
                    return work.apply(session);
                  });
          remaining(request, until);
          requireTaskSession(session, leaf, connection);
          return result;
        }
      }
      // No Session monitor or database transaction is held while awaiting stream commit.
      Context.CancellationListener cancelled = ignored -> waiter.ready().complete(null);
      request.addListener(cancelled, Runnable::run);
      try {
        waiter.ready().get(remaining(request, until), TimeUnit.NANOSECONDS);
      } catch (TimeoutException error) {
        throw Status.DEADLINE_EXCEEDED.asRuntimeException();
      } catch (InterruptedException error) {
        Thread.currentThread().interrupt();
        throw Status.CANCELLED.asRuntimeException();
      } catch (ExecutionException error) {
        throw new AurigaException(CommonErrors.UNAVAILABLE);
      } finally {
        request.removeListener(cancelled);
        session.memoryWaiters.remove(waiter);
      }
    }
  }

  private static long remaining(Context request, long until) {
    if (request.isCancelled()) {
      var status = Contexts.statusFromCancelled(request);
      throw (status == null ? Status.CANCELLED : status).asRuntimeException();
    }
    long left = until - System.nanoTime();
    if (request.getDeadline() != null)
      left = Math.min(left, request.getDeadline().timeRemaining(TimeUnit.NANOSECONDS));
    if (left <= 0) throw Status.DEADLINE_EXCEEDED.asRuntimeException();
    return left;
  }

  private void requireTaskSession(Session session, X509Certificate leaf, Connection connection) {
    if (session.closed
        || !session.hello
        || !session.inventory
        || !session.sharedPreparation
        || !session.leaf.equals(leaf)
        || session.connection == null
        || !session.connection.same(connection)
        || sessions.get(session.node) != session)
      throw new AurigaException(CommonErrors.UNAVAILABLE);
  }

  private static final int MAX_LABEL_KEY_LENGTH = 128;
  private static final int MAX_LABEL_VALUE_LENGTH = 63;

  /**
   * Extracts valid non-reserved scheduling labels from a node Hello payload.
   *
   * <p>System capability labels prefixed with {@code auriga.} and malformed entries are ignored so
   * untrusted or internal labels never pollute {@code node.labels}.
   */
  public static Map<String, String> filterHelloLabels(Map<String, String> labels) {
    if (labels == null || labels.isEmpty()) return Map.of();
    Map<String, String> out = new TreeMap<>();
    for (var entry : labels.entrySet()) {
      String key = entry.getKey();
      String value = entry.getValue();
      if (isValidHelloLabel(key, value)) out.put(key, value);
    }
    return out;
  }

  private static boolean isValidHelloLabel(String key, String value) {
    if (key == null || value == null || key.isEmpty() || value.isEmpty()) return false;
    if (key.length() > MAX_LABEL_KEY_LENGTH || value.length() > MAX_LABEL_VALUE_LENGTH)
      return false;
    if (key.toLowerCase(Locale.ROOT).startsWith("auriga.")) return false;
    return validLabelToken(key, true) && validLabelToken(value, false);
  }

  private static boolean validLabelToken(String token, boolean allowSlash) {
    if (token.isEmpty()) return false;
    if (!isAsciiAlnum(token.charAt(0)) || !isAsciiAlnum(token.charAt(token.length() - 1)))
      return false;
    for (int i = 0; i < token.length(); i++) {
      char c = token.charAt(i);
      if (isAsciiAlnum(c) || c == '-' || c == '_' || c == '.' || (allowSlash && c == '/')) continue;
      return false;
    }
    return true;
  }

  private static boolean isAsciiAlnum(char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
  }

  private static StreamObserver<SessionRequest> ignored() {
    return new StreamObserver<>() {
      public void onNext(SessionRequest ignored) {}

      public void onError(Throwable ignored) {}

      public void onCompleted() {}
    };
  }

  public void dispatch() {
    for (var s : List.copyOf(sessions.values())) s.dispatch();
  }

  public void expire() {
    for (var s : List.copyOf(sessions.values())) {
      s.checkTimeouts();
      if (s.seen.isBefore(workspace.clock.instant().minusSeconds(60)))
        s.fail(new AurigaException(CommonErrors.UNAVAILABLE));
    }
  }

  public void revoke(UUID node) {
    var s = sessions.get(node);
    if (s != null) s.fail(new AurigaException(CommonErrors.UNAUTHENTICATED));
  }

  @Override
  public void close() {
    notifications.shutdownNow();
    for (var s : List.copyOf(sessions.values()))
      s.fail(new AurigaException(CommonErrors.UNAVAILABLE));
  }

  private final class Session implements StreamObserver<SessionRequest> {
    final UUID node, tenant;
    final X509Certificate leaf;
    final Connection connection = CONNECTION.get();
    final StreamObserver<SessionResponse> output;
    volatile Instant seen = workspace.clock.instant();
    boolean hello, inventory;
    volatile boolean closed;
    final Map<String, Long> memoryCommittedUntil = new HashMap<>();
    final Set<MemoryWaiter> memoryWaiters = ConcurrentHashMap.newKeySet();
    boolean sharedPreparation;
    boolean legacyArchive;
    boolean emptyPoolRecovery;
    boolean fencedPurge;
    EmptySharedPoolRecoveryIntent poolRecoveryInFlight;
    long poolRecoveryWaitUntil;
    LegacyWorkspaceArchiveIntent legacyArchiveInFlight;
    long legacyArchiveWaitUntil;
    final LinkedHashMap<UUID, SharedDshNodeRuntime.Delivery> sharedInFlight = new LinkedHashMap<>();
    UUID sharedCursor;
    UUID sharedViewCursor;
    final UUID holder = auriga.common.persistence.UuidV7.next();
    final long connectedAt = workspace.clock.instant().getEpochSecond();
    final NodeSessionLease lease;
    final NodeOutput outbound;
    final NodeDeliveries deliveries =
        new NodeDeliveries(enrollment.store, workspace.clock, workspace::dispatchable);
    final Map<UUID, NodeDeliveries.Delivery> inFlight = new HashMap<>();
    UUID specCursor;
    boolean acquired;
    final Map<String, Long> sent = new HashMap<>();

    Session(UUID node, UUID tenant, X509Certificate leaf, StreamObserver<SessionResponse> output) {
      this.node = node;
      this.tenant = tenant;
      this.leaf = leaf;
      this.output = output;
      this.lease = new NodeSessionLease(enrollment.store, tenant, node, holder);
      this.outbound =
          new NodeOutput(
              output,
              this::fail,
              () -> onError(io.grpc.Status.CANCELLED.asRuntimeException()),
              workspace.clock);
    }

    void acquire() {
      lease.acquire();
      acquired = true;
    }

    void release() {
      if (!acquired) return;
      acquired = false;
      try {
        lease.release();
      } catch (RuntimeException e) {
        org.slf4j.LoggerFactory.getLogger(getClass()).warn("Cannot release node session lease", e);
      }
    }

    @Override
    public synchronized void onNext(SessionRequest request) {
      if (closed) return;
      try {
        java.util.List<SessionResponse> responses = new java.util.ArrayList<>();
        enrollment.identity(leaf);
        var initialEntry = observeInitialEntry(request);
        lease.guard(
            () -> {
              if (!hello) {
                if (!request.hasHello())
                  throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
                Hello h = request.getHello();
                if (!h.getIngressEndpoint().isEmpty()
                    && !WorkspaceRoutes.validEndpoint(h.getIngressEndpoint()))
                  throw new AurigaException(CommonErrors.VALIDATION_FAILED);
                if (!h.getNodeId().equals(node.toString()))
                  throw new AurigaException(CommonErrors.UNAUTHENTICATED);
                if (h.getProtocolVersion() != 1
                    || h.getCapacity().getCpuMillis() < 0
                    || h.getCapacity().getMemoryMb() < 0
                    || h.getCapacity().getDiskGb() < 0)
                  throw new AurigaException(CommonErrors.VALIDATION_FAILED);
                String keyId =
                    HexFormat.of()
                        .formatHex(
                            WorkspaceCrypto.hash(
                                enrollment.store.tx(
                                    () -> (byte[]) enrollment.store.node(node).get("sealing_key"))))
                        .substring(0, 16);
                if (!h.getSealingKeyId().equals(keyId))
                  throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
                Instant now = workspace.clock.instant();
                String helloLabels =
                    WorkspaceService.JSON.writeValueAsString(filterHelloLabels(h.getLabelsMap()));
                enrollment.store.tx(
                    () ->
                        enrollment.store.jdbc.update(
                            "UPDATE node SET hello=?,hello_at=?,last_seen_at=?,agent_version=?,ingress_endpoint=?,"
                                + "labels=CASE WHEN hello IS NULL AND labels='{}'::jsonb THEN ?::jsonb ELSE labels END"
                                + " WHERE tenant_id=? AND id=?",
                            h.toByteArray(),
                            time(now),
                            time(now),
                            h.getAgentVersion(),
                            h.getIngressEndpoint(),
                            helloLabels,
                            tenant,
                            node));
                hello = true;
                sharedPreparation = SharedDshNodeRuntime.supports(h);
                emptyPoolRecovery = SharedDshNodeRuntime.supportsEmptyRecovery(h);
                fencedPurge =
                    h.getOs().equals("linux")
                        && h.getDriversList().contains(RuntimeKind.RUNTIME_KIND_DOCKER)
                        && "fenced-v1"
                            .equals(h.getLabelsOrDefault("auriga.legacy-workspace-purge", ""));
                legacyArchive =
                    h.getOs().equals("linux")
                        && h.getDriversList().contains(RuntimeKind.RUNTIME_KIND_DOCKER)
                        && "copy-v1"
                            .equals(
                                h.getLabelsOrDefault(
                                    SharedDshNodeRuntime.LEGACY_ARCHIVE_CAPABILITY, ""));
                responses.add(
                    SessionResponse.newBuilder()
                        .setWelcome(
                            Welcome.newBuilder()
                                .setNodeId(node.toString())
                                .setProtocolVersion(1)
                                .setServerTime(NodeEnrollment.timestamp(now))
                                .setHeartbeatInterval(Duration.newBuilder().setSeconds(15)))
                        .build());
              } else {
                if (request.hasHello() || !inventory && !request.hasInventory())
                  throw new AurigaException(CommonErrors.PRECONDITION_FAILED);
                if (request.hasInventory()) {
                  inventory = true;
                  for (var status : request.getInventory().getInstancesList())
                    workspace.inventory(node, status);
                } else if (request.hasStatus()) {
                  workspace.status(node, request.getStatus());
                  if (request.getStatus().getPhase() == InstancePhase.INSTANCE_PHASE_ABSENT) {
                    for (var delivery : List.copyOf(inFlight.values()))
                      if (delivery.instance().toString().equals(request.getStatus().getInstanceId())
                          && delivery.kind().equals("delete")
                          && delivery.generation() == request.getStatus().getObservedGeneration()) {
                        deliveries.deleted(node, holder, delivery, request.getStatus());
                        inFlight.remove(delivery.id());
                      }
                  }
                } else if (request.hasWake()) workspace.wake(node, request.getWake());
                else if (request.hasUsage())
                  enrollment.store.tx(
                      () -> {
                        enrollment.store.jdbc.update(
                            "UPDATE node SET usage=?,last_seen_at=? WHERE tenant_id=? AND id=?",
                            request.getUsage().toByteArray(),
                            time(workspace.clock.instant()),
                            tenant,
                            node);
                        for (var usage : request.getUsage().getInstancesList()) {
                          UUID id;
                          try {
                            id = UUID.fromString(usage.getInstanceId());
                          } catch (IllegalArgumentException e) {
                            continue;
                          }
                          enrollment.store.jdbc.update(
                              "UPDATE instance SET cpu_seen_at=?,cpu_active=?,last_activity_at=CASE WHEN ? THEN ? ELSE last_activity_at END WHERE tenant_id=? AND id=? AND node_id=? AND NOT deleted",
                              time(workspace.clock.instant()),
                              usage.getRecentCpuActive(),
                              usage.getRecentCpuActive(),
                              time(workspace.clock.instant()),
                              tenant,
                              id,
                              node);
                        }
                        return null;
                      });
                else if (request.hasResult()) {
                  var result = request.getResult();
                  UUID id;
                  try {
                    id = UUID.fromString(result.getCommandId());
                  } catch (IllegalArgumentException e) {
                    return null;
                  }
                  var delivery = inFlight.get(id);
                  if (delivery != null
                      && delivery.kind().equals("restart")
                      && delivery.instance().toString().equals(result.getInstanceId())) {
                    deliveries.result(node, holder, delivery, result);
                    inFlight.remove(id);
                  }
                } else if (request.hasSharedDshRuntimeReceipt()
                    && sharedRuntime != null
                    && sharedPreparation) {
                  for (var sent : List.copyOf(sharedInFlight.values())) {
                    if (sharedRuntime.receipt(
                        node, sent, request.getSharedDshRuntimeReceipt(), initialEntry)) {
                      sharedInFlight.remove(sent.id());
                      break;
                    }
                  }
                } else if (request.hasEmptySharedPoolRecoveryReceipt()
                    && sharedRuntime != null
                    && emptyPoolRecovery
                    && poolRecoveryInFlight != null) {
                  if (sharedRuntime.acceptEmptyPoolRecovery(
                      node, poolRecoveryInFlight, request.getEmptySharedPoolRecoveryReceipt())) {
                    poolRecoveryInFlight = null;
                    poolRecoveryWaitUntil = 0;
                  }
                } else if (request.hasLegacyWorkspaceArchiveReceipt()
                    && sharedRuntime != null
                    && legacyArchive) {
                  if (legacyArchiveInFlight != null
                      && sharedRuntime.recordLegacyArchive(
                          node,
                          legacyArchiveInFlight,
                          request.getLegacyWorkspaceArchiveReceipt())) {
                    legacyArchiveInFlight = null;
                    legacyArchiveWaitUntil = 0;
                  }
                } else if (request.hasSharedDshResourceReport()
                    && sharedRuntime != null
                    && sharedPreparation) {
                  sharedRuntime.resourceReport(node, request.getSharedDshResourceReport());
                } else if (request.hasSharedDshGuardianImpact()
                    && sharedRuntime != null
                    && sharedPreparation) {
                  sharedRuntime.guardian(node, request.getSharedDshGuardianImpact());
                } else if (request.hasSharedDshPoolMemorySample()
                    && sharedRuntime != null
                    && sharedPreparation) {
                  sharedRuntime.memory(
                      node, holder, connectedAt, request.getSharedDshPoolMemorySample());
                } else if (!request.hasLog())
                  throw new AurigaException(CommonErrors.VALIDATION_FAILED);
              }
              seen = workspace.clock.instant();
              return null;
            });
        if (request.hasSharedDshPoolMemorySample() && sessions.get(node) == this) {
          // lease.guard has returned: validation and the surrounding transaction committed.
          var sample = request.getSharedDshPoolMemorySample();
          memoryCommittedUntil.put(sample.getPhysicalInstanceId(), sample.getValidUntil());
          for (var waiter : memoryWaiters)
            if (waiter.pool().equals(sample.getPhysicalInstanceId())) {
              memoryWaiters.remove(waiter);
              waiter.ready().complete(null);
            }
        }
        for (var response : responses) if (!outbound.send(response)) return;
        if (request.hasInventory()) dispatch();
      } catch (RuntimeException e) {
        fail(e);
      }
    }

    private Optional<SharedDshBinding> observeInitialEntry(SessionRequest request) {
      if (!hello
          || !inventory
          || sharedRuntime == null
          || !sharedPreparation
          || !request.hasSharedDshRuntimeReceipt()
          || !request.getSharedDshRuntimeReceipt().getAction().equals("prepare-empty"))
        return Optional.empty();
      return TenantContext.call(
          tenant,
          () -> {
            for (var sent : sharedInFlight.values()) {
              var observed =
                  sharedRuntime.observeInitial(sent, request.getSharedDshRuntimeReceipt());
              if (observed.isPresent()) return observed;
            }
            return Optional.empty();
          });
    }

    synchronized void checkTimeouts() {
      if (closed) return;
      outbound.checkStalled();
      if (closed) return;
      var overdue =
          inFlight.values().stream()
              .filter(d -> !d.deadline().isAfter(workspace.clock.instant()))
              .toList();
      if (overdue.isEmpty()) return;
      try {
        lease.guard(
            () -> {
              for (var delivery : overdue) deliveries.timeout(node, holder, delivery);
              return null;
            });
      } catch (RuntimeException e) {
        fail(e);
        return;
      }
      for (var delivery : overdue) inFlight.remove(delivery.id());
    }

    synchronized void dispatch() {
      if (closed || !inventory) return;
      checkTimeouts();
      if (closed) return;
      try {
        enrollment.identity(leaf);
        var messages =
            lease.guard(
                () -> {
                  List<SessionResponse> frames = new ArrayList<>();
                  var rows =
                      enrollment.store.jdbc.queryForList(
                          "SELECT * FROM instance WHERE tenant_id=? AND node_id=? AND NOT deleted AND (?::uuid IS NULL OR id>?) ORDER BY id LIMIT 64",
                          tenant,
                          node,
                          specCursor,
                          specCursor);
                  for (var row : rows) {
                    var spec = workspace.dispatchSpec(row);
                    if (spec == null) continue;
                    String id = spec.getInstanceId();
                    if (!Objects.equals(sent.get(id), spec.getGeneration())) {
                      frames.add(
                          SessionResponse.newBuilder()
                              .setApply(WorkspaceStartupTrace.dispatch(row, spec))
                              .build());
                      sent.put(id, spec.getGeneration());
                    }
                  }
                  specCursor = rows.size() < 64 ? null : (UUID) rows.getLast().get("id");
                  for (var delivery :
                      deliveries.claim(node, holder, inFlight.keySet(), fencedPurge)) {
                    inFlight.put(delivery.id(), delivery);
                    frames.add(delivery.message());
                  }
                  long now = workspace.clock.instant().getEpochSecond();
                  if (sharedRuntime != null && emptyPoolRecovery && now >= poolRecoveryWaitUntil) {
                    try {
                      poolRecoveryInFlight =
                          sharedRuntime.pendingEmptyPoolRecovery(node).orElse(null);
                    } catch (AurigaException unavailable) {
                      poolRecoveryInFlight = null;
                    }
                    if (poolRecoveryInFlight != null) {
                      poolRecoveryWaitUntil = now + 130;
                      frames.add(
                          SessionResponse.newBuilder()
                              .setEmptySharedPoolRecoveryIntent(poolRecoveryInFlight)
                              .build());
                    }
                  }
                  if (sharedRuntime != null && legacyArchive && now >= legacyArchiveWaitUntil) {
                    legacyArchiveInFlight = sharedRuntime.pendingLegacyArchive(node).orElse(null);
                    if (legacyArchiveInFlight != null) {
                      legacyArchiveWaitUntil =
                          now + SharedDshNodeRuntime.LEGACY_ARCHIVE_ATTEMPT_SECONDS;
                      frames.add(
                          SessionResponse.newBuilder()
                              .setLegacyWorkspaceArchiveIntent(legacyArchiveInFlight)
                              .build());
                    }
                  }
                  if (sharedRuntime != null && sharedPreparation) {
                    var batch = sharedRuntime.pending(node, sharedCursor);
                    sharedCursor = batch.next();
                    var views = sharedRuntime.views(node, sharedViewCursor);
                    sharedViewCursor = views.next();
                    var emittedViews = new HashSet<String>();
                    for (var view : views.views()) {
                      emittedViews.add(view.getBinding().getPlacementId());
                      frames.add(
                          SessionResponse.newBuilder().setSharedDshResourceView(view).build());
                    }
                    // Ensure an authoritative resource view precedes every non-stop intent even
                    // when the paginated views cursor has moved past this placement.
                    for (var delivery : batch.deliveries()) {
                      var intent = delivery.intent();
                      if (!intent.getAction().equals("stop-pool")
                          && emittedViews.add(intent.getBinding().getPlacementId())) {
                        sharedRuntime
                            .view(node, intent.getBinding())
                            .ifPresent(
                                view ->
                                    frames.add(
                                        SessionResponse.newBuilder()
                                            .setSharedDshResourceView(view)
                                            .build()));
                      }
                    }
                    for (var delivery : batch.deliveries()) {
                      // Bound each stream's correlation state. Evicted commands remain in the
                      // durable outbox and are retried on the next scan or reconnect.
                      if (sharedInFlight.size() >= 100) sharedInFlight.pollFirstEntry();
                      sharedInFlight.put(delivery.id(), delivery);
                      frames.add(
                          SessionResponse.newBuilder()
                              .setSharedDshRuntimeIntent(delivery.intent())
                              .build());
                    }
                  }
                  return frames;
                });
        if (!messages.isEmpty())
          org.slf4j.LoggerFactory.getLogger(getClass())
              .info("node {}: dispatching {} control message(s)", node, messages.size());
        for (var message : messages) if (!outbound.send(message)) break;
      } catch (RuntimeException e) {
        org.slf4j.LoggerFactory.getLogger(getClass())
            .warn("node {}: dispatch failed, closing session", node, e);
        fail(e);
      }
    }

    synchronized void fail(Throwable error) {
      if (closed) return;
      org.slf4j.LoggerFactory.getLogger(getClass())
          .info("node {}: session closed ({})", node, error.toString());
      closed = true;
      wakeMemoryWaiters();
      sessions.remove(node, this);
      release();
      if (outbound != null) outbound.terminate(NodeGrpcServer.status(error));
    }

    @Override
    public synchronized void onError(Throwable error) {
      if (closed) return;
      closed = true;
      wakeMemoryWaiters();
      sessions.remove(node, this);
      release();
      outbound.terminate(null);
    }

    @Override
    public synchronized void onCompleted() {
      if (closed) return;
      closed = true;
      wakeMemoryWaiters();
      sessions.remove(node, this);
      release();
      outbound.terminate(null);
    }

    private void wakeMemoryWaiters() {
      for (var waiter : memoryWaiters) waiter.ready().complete(null);
      memoryWaiters.clear();
    }
  }
}
