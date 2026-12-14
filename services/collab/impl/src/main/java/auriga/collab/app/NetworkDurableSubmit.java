package auriga.collab.app;

import auriga.collab.api.NetworkSourceAuthority.Source;
import auriga.collab.app.NetworkMailboxWireService.SourceGate;
import auriga.collab.grpc.NetworkSourceGrpcAuthority;
import auriga.common.context.TenantContext;
import auriga.common.error.AurigaException;
import auriga.common.persistence.TenantTransactionManager;
import auriga.common.persistence.UuidV7;
import auriga.contracts.iam.v1.*;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Ordinary online session unicast: freeze, authorize without PG resources, then locked CAS. */
final class NetworkDurableSubmit {
  private static final Duration RESERVATION_TTL = Duration.ofSeconds(30);
  private final NetworkMailboxWireService wire;
  private final NetworkMailboxService mailbox;
  private final JdbcTemplate jdbc;
  private final TransactionTemplate tx;
  private final NetworkSourceGrpcAuthority authority;
  private final Clock clock;

  NetworkDurableSubmit(
      NetworkMailboxWireService wire,
      NetworkMailboxService mailbox,
      JdbcTemplate jdbc,
      TenantTransactionManager manager,
      NetworkSourceGrpcAuthority authority,
      Clock clock) {
    this.wire = wire;
    this.mailbox = mailbox;
    this.jdbc = jdbc;
    tx = new TransactionTemplate(manager);
    this.authority = authority;
    this.clock = clock;
  }

  static void validate(JsonNode request) {
    NetworkSchemas.validate("send", "SubmitRequest", request);
    for (String forbidden :
        List.of(
            "from",
            "tenant",
            "tenant_id",
            "realm",
            "node",
            "user",
            "sender_kind",
            "reply_to",
            "source_context",
            "server_auth",
            "authorization_ref",
            "origin",
            "correlation_id",
            "causation_id")) check(!request.has(forbidden));
    check(!request.has("lookup_only") || "message".equals(request.path("kind").asString()));
    boolean contact = "first_contact".equals(request.path("kind").asString());
    check(
        (contact
                ? "system".equals(request.path("to").path("type").asString())
                    && "conversation".equals(request.path("contact_scope").asString())
                    && !request.has("thread_id")
                    && request.hasNonNull("response_deadline")
                    && request.path("ttl").asInt() > 0
                    && request.path("ttl").asInt() <= 120
                    && request.path("body").path("text").asString().isEmpty()
                : "message".equals(request.path("kind").asString())
                    && "session".equals(request.path("to").path("type").asString()))
            && "durable".equals(request.path("durability").asString())
            && request.path("source").hasNonNull("source_binding")
            && !request.path("source").has("human_intent_id")
            && !request.has("in_reply_to")
            && !request.has("reply_mode")
            && (!request.has("dispatch_mode")
                || "atomic".equals(request.path("dispatch_mode").asString())));
  }

  String submit(NetworkAuthorityConnection connection, byte[] bytes) {
    var request = NetworkJson.parse(bytes);
    validate(request);
    check(connection.getRealm().equals(request.path("to").path("realm").asString()));
    var contactCeilings =
        "first_contact".equals(request.path("kind").asString())
            ? mailbox.automaticContactCeilings(connection.getRealm(), connection.getNode())
            : null;
    return authority.sourceRequest(
        () -> {
          // Request ID is an internal correlation only; the HTTPS body remains SubmitRequest.
          var gate =
              wire.sourceGate(
                  connection, NetworkJson.object().put("request_id", UuidV7.next().toString()));
          if (request.has("lookup_only")) {
            var original = ((ObjectNode) request).deepCopy();
            original.remove("lookup_only");
            return tx.execute(status -> lookup(gate, original));
          }
          var frozen = tx.execute(s -> freeze(gate, request, contactCeilings));
          // Surface quota errors only after the cooldown/freeze has committed.
          if (frozen.error() != null) throw new AurigaException(frozen.error());
          var pending = frozen.row();
          var saved = outcome(pending);
          if (saved.terminal()) return saved.replay();
          SourceGate targetGate;
          Instant until;
          try {
            var target =
                targetConnection(
                    NetworkJson.parse(pending.get("target_fence_json").toString()).path("node"));
            targetGate =
                wire.sourceGate(
                    target, NetworkJson.object().put("request_id", UuidV7.next().toString()));
            until =
                authority.withTarget(
                    target,
                    targetGate.target(),
                    () ->
                        authority.authorizeDelivery(
                            tenant(),
                            pending.get("message_json").toString(),
                            pending.get("source_context_json").toString(),
                            target.getNode()));
            // Refresh both authenticated connections outside the final transaction; local
            // generations
            // and source permission/stop versions are still rechecked under locks below.
            Instant refreshed = wire.refreshSourceGate(gate);
            Instant targetUntil = wire.refreshSourceGate(targetGate);
            until = Collections.min(List.of(until, refreshed, targetUntil));
          } catch (RuntimeException error) {
            // A remote failure is before local storage. End transport-failed/cancelled attempts;
            // a denial or overload can retry only while the original local facts remain valid.
            boolean interrupted = Thread.interrupted();
            SubmitOutcome ended;
            try {
              boolean close =
                  interrupted
                      || cancelled()
                      || !(error instanceof AurigaException a
                          && (NetworkErrors.UNAUTHORIZED.code().equals(a.errorCode().code())
                              || NetworkErrors.OVERLOADED.code().equals(a.errorCode().code())));
              ended = tx.execute(s -> reconcile(gate, pending, close));
            } finally {
              if (interrupted) Thread.currentThread().interrupt();
            }
            if (ended.terminal()) return ended.replay();
            throw error;
          }
          Instant authorizedUntil = until;
          return tx.execute(s -> commit(gate, targetGate, request, pending, authorizedUntil))
              .replay();
        });
  }

  // Missing and pending rows are never permission to submit. Do not even
  // close expired reservations here. Only the original send path may do that.
  private String lookup(SourceGate gate, JsonNode request) {
    wire.lockSourceGate(gate, false);
    String binding = request.path("source").path("source_binding").asString();
    var source = source(binding, false);
    check(
        gate.connection().getNode().equals(source.get("node_id"))
            && gate.connection().getRealm().equals(source.get("realm")));
    var id = request.path("idempotency");
    var rows =
        jdbc.queryForList(
            """
        SELECT result_json FROM collab.network_submit
        WHERE tenant_id=? AND source_binding=? AND producer_epoch=? AND producer_key=?
          AND request_json=? AND result_json IS NOT NULL
        """,
            tenant(),
            binding,
            id.path("producer_epoch").asString(),
            id.path("key").asString(),
            NetworkJson.canonical(request));
    if (rows.size() != 1) throw new AurigaException(NetworkErrors.CONFLICT);
    return (String) rows.getFirst().get("result_json");
  }

  private record Frozen(Map<String, Object> row, auriga.common.error.ErrorCode error) {}

  private Frozen freeze(
      SourceGate gate, JsonNode request, auriga.iam.api.NetworkAuthority.Decision contactCeilings) {
    lockNodes(
        gate.connection().getRealm(),
        gate.connection().getNode(),
        request.path("to").path("node").asString());
    wire.lockSourceGate(gate, false);
    String binding = request.path("source").path("source_binding").asString();
    var source = source(binding, false);
    check(
        gate.connection().getNode().equals(source.get("node_id"))
            && gate.connection().getRealm().equals(source.get("realm")));
    var idempotency = request.path("idempotency");
    var found =
        jdbc.queryForList(
            "SELECT * FROM collab.network_submit WHERE tenant_id=? AND source_binding=? AND producer_epoch=? AND producer_key=? FOR UPDATE",
            tenant(),
            binding,
            idempotency.path("producer_epoch").asString(),
            idempotency.path("key").asString());
    if (!found.isEmpty()) {
      var original = found.getFirst();
      check(NetworkJson.canonical(request).equals(original.get("request_json")));
      // Lookup precedes fresh source/epoch checks: committed results survive source expiry,
      // stop and connection takeover, while current authenticated node ownership is required.
      if (!outcome(original).terminal() && reservationExpired(original)) reject(original);
      return new Frozen(original, null);
    }
    var node = node(gate.connection().getRealm(), gate.connection().getNode());
    check(
        node.get("producer_epoch")
            .toString()
            .equals(idempotency.path("producer_epoch").asString()));
    var observation = observation(source, gate);
    var local =
        registration(
            gate.connection().getRealm(),
            gate.connection().getNode(),
            observation.getSource().getRegistration().getLocal());
    checkRegistration(local, observation.getSource().getRegistration());
    var target = target(request.path("to"));
    var from = observation.getSource();
    var verified =
        new Source(
            gate.connection().getRealm(),
            gate.connection().getNode(),
            from.getRegistration().getLocal(),
            "session",
            "agent",
            from.getOwnerUserId(),
            "协作来源",
            null,
            Instant.parse(observation.getObservedAt()),
            binding,
            Long.toUnsignedString(from.getRevision()),
            Long.toUnsignedString(observation.getPolicyRevision()),
            ((Timestamp) source.get("valid_until")).toInstant());
    var fields = ((ObjectNode) request).deepCopy();
    fields.remove(List.of("kind", "source", "idempotency", "thread_id"));
    Instant issued = clock.instant();
    if (contactCeilings != null) {
      // Retries retain the original submission deadline even if HTTP arrives late.
      Instant deadline = Instant.parse(request.path("response_deadline").asString());
      if (!deadline.isAfter(issued)) throw new AurigaException(NetworkErrors.CONTACT_DENIED);
      long seconds = deadline.getEpochSecond() - issued.getEpochSecond();
      check(seconds <= request.path("ttl").asInt());
      fields.put("ttl", seconds);
    }
    UUID messageId = UuidV7.next();
    var store =
        new NetworkMailboxService.StoreRequest(
            tenant(),
            verified.realm(),
            verified.node(),
            verified.local(),
            request.path("kind").asString(),
            NetworkJson.canonical(request.path("body")),
            request.has("thread_id") ? uuid(request.path("thread_id").asString()) : null,
            List.of(
                new NetworkMailboxService.NodeTarget(
                    request.path("to").path("node").asString(),
                    List.of(request.path("to").path("local").asString()))),
            contactCeilings == null ? null : "conversation",
            null,
            true);
    var message =
        NetworkSourceStamp.message(
            store,
            verified,
            messageId,
            issued,
            NetworkJson.canonical(fields),
            null,
            request.path("to").path("type").asString());
    UUID thread = uuid(message.path("thread_id").asString());
    lockThread(thread);
    // The pending row remains the exclusive sequence reservation after this short transaction.
    // Reject other keys before freezing them, so their original key can safely retry later.
    mailbox.requireThreadUnreserved(tenant(), thread);
    message.put("thread_sequence", nextSequence(thread));
    var context = NetworkSourceStamp.context(verified, message);
    mailbox.preflightSubmit(message, context);
    if (contactCeilings != null) {
      var reservation =
          mailbox.reserveAutomaticContact(
              tenant(),
              verified,
              store.targets().getFirst().nodeId(),
              idempotency.path("producer_epoch").asString(),
              idempotency.path("key").asString(),
              NetworkJson.digest(request),
              Instant.parse(message.path("expires_at").asString()),
              contactCeilings);
      if (reservation.error() != null) return new Frozen(null, reservation.error());
    }
    UUID id = UuidV7.next();
    jdbc.update(
        """
        INSERT INTO collab.network_submit(id,tenant_id,source_binding,producer_epoch,producer_key,request_json,
          message_id,delivery_id,recipient_id,message_json,source_context_json,source_fence_json,target_fence_json,reservation_until,retain_until)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        """,
        id,
        tenant(),
        binding,
        idempotency.path("producer_epoch").asString(),
        idempotency.path("key").asString(),
        NetworkJson.canonical(request),
        messageId,
        UuidV7.next(),
        UuidV7.next(),
        NetworkJson.canonical(message),
        NetworkJson.canonical(context),
        fence(source, local, contactCeilings == null ? null : node),
        NetworkJson.canonical(target),
        Timestamp.from(
            Collections.min(
                List.of(
                    clock.instant().plus(RESERVATION_TTL),
                    Instant.parse(message.path("expires_at").asString())))),
        Timestamp.from(
            Instant.parse(message.path("expires_at").asString()).plus(Duration.ofDays(7))));
    return new Frozen(
        jdbc.queryForMap(
            "SELECT * FROM collab.network_submit WHERE tenant_id=? AND id=?", tenant(), id),
        null);
  }

  private SubmitOutcome commit(
      SourceGate gate,
      SourceGate targetGate,
      JsonNode request,
      Map<String, Object> pending,
      Instant until) {
    lockNodes(
        gate.connection().getRealm(),
        gate.connection().getNode(),
        targetGate.connection().getNode());
    UUID thread =
        uuid(
            NetworkJson.parse(pending.get("message_json").toString()).path("thread_id").asString());
    lockThread(thread);
    var current =
        jdbc.queryForMap(
            "SELECT * FROM collab.network_submit WHERE tenant_id=? AND id=? FOR UPDATE",
            tenant(),
            pending.get("id"));
    var saved = outcome(current);
    if (saved.terminal()) return saved;
    if (reservationExpired(current) || cancelled()) return reject(current);
    var message = (ObjectNode) NetworkJson.parse(current.get("message_json").toString());
    try {
      check(until.isAfter(clock.instant()));
      validateFrozen(gate, current);
      wire.lockSourceGate(targetGate, false);
      check(nextSequence(thread).equals(message.path("thread_sequence").asString()));
      mailbox.preflightSubmit(
          message, (ObjectNode) NetworkJson.parse(current.get("source_context_json").toString()));
    } catch (AurigaException invalid) {
      // Return the outcome so the transaction commits this terminal fence before replay throws.
      return reject(current);
    }
    if (reservationExpired(current) || cancelled()) return reject(current);
    jdbc.update(
        """
        INSERT INTO collab.network_message(id,tenant_id,realm,kind,body,source_node,source_local,thread_id,message_json,source_context_json)
        VALUES (?,?,?,?,?,?,?,?,?,?)
        """,
        pending.get("message_id"),
        tenant(),
        gate.connection().getRealm(),
        message.path("kind").asString(),
        NetworkJson.canonical(request.path("body")),
        gate.connection().getNode(),
        message.path("from").path("local").asString(),
        thread,
        pending.get("message_json"),
        pending.get("source_context_json"));
    long seq =
        jdbc.queryForObject(
            "UPDATE collab.network_node SET head_seq=head_seq+1,updated_at=now() WHERE tenant_id=? AND realm=? AND node_id=? RETURNING head_seq",
            Long.class,
            tenant(),
            targetGate.connection().getRealm(),
            targetGate.connection().getNode());
    jdbc.update(
        "INSERT INTO collab.network_mail_item(id,tenant_id,message_id,target_realm,target_node,mail_seq) VALUES (?,?,?,?,?,?)",
        pending.get("delivery_id"),
        tenant(),
        pending.get("message_id"),
        targetGate.connection().getRealm(),
        targetGate.connection().getNode(),
        seq);
    var receivePolicy = NetworkJson.parse(current.get("target_fence_json").toString()).path("node");
    jdbc.update(
        """
        INSERT INTO collab.network_recipient(id,tenant_id,delivery_id,target_local,receive_policy_version)
        VALUES (?,?,?,?,?)
        """,
        pending.get("recipient_id"),
        tenant(),
        pending.get("delivery_id"),
        request.path("to").path("local").asString(),
        receivePolicy.path("receive_policy_enabled").isNull()
            ? null
            : Long.valueOf(receivePolicy.path("receive_policy_version").asString()));
    boolean contact = "first_contact".equals(message.path("kind").asString());
    if (contact) {
      jdbc.update(
          """
          INSERT INTO collab.network_contact(id,tenant_id,message_id,scope,status,
            source_realm,source_node,source_local,target_realm,target_node,expires_at,status_viewer,decided_at,
            receive_policy_version,source_receive_policy_version)
          VALUES (?,?,?,'conversation','allowed',?,?,?,?,?,?,true,now(),?,?)
          """,
          pending.get("message_id"),
          tenant(),
          pending.get("message_id"),
          gate.connection().getRealm(),
          gate.connection().getNode(),
          message.path("from").path("local").asString(),
          targetGate.connection().getRealm(),
          targetGate.connection().getNode(),
          Timestamp.from(Instant.parse(message.path("expires_at").asString())),
          Long.valueOf(receivePolicy.path("receive_policy_version").asString()),
          Long.valueOf(
              NetworkJson.parse(current.get("source_fence_json").toString())
                  .path("receive_policy_version")
                  .asString()));
      check(
          jdbc.update(
                  """
          UPDATE collab.network_contact_submission SET message_id=?
          WHERE tenant_id=? AND realm=? AND source_node=? AND source_local=?
            AND producer_epoch=? AND idempotency_key=? AND fingerprint=? AND message_id IS NULL
          """,
                  pending.get("message_id"),
                  tenant(),
                  gate.connection().getRealm(),
                  gate.connection().getNode(),
                  message.path("from").path("local").asString(),
                  request.path("idempotency").path("producer_epoch").asString(),
                  request.path("idempotency").path("key").asString(),
                  NetworkJson.digest(request))
              == 1);
    }
    var result =
        NetworkJson.object()
            .put("status", contact ? "contact_pending" : "platform_stored")
            .put("message_id", pending.get("message_id").toString())
            .put("thread_id", thread.toString())
            .put("message_class", "unicast")
            .put("dispatch_status", "pending")
            .put("expires_at", message.path("expires_at").asString());
    result.set("from", message.path("from"));
    result.set("to", message.path("to"));
    NetworkSchemas.validate("send", "SendResult", result);
    String json = NetworkJson.canonical(result);
    check(
        jdbc.update(
                "UPDATE collab.network_submit SET result_json=?,reservation_until=NULL WHERE tenant_id=? AND id=? AND result_json IS NULL AND failure_code IS NULL",
                json,
                tenant(),
                pending.get("id"))
            == 1);
    return new SubmitOutcome(json, false);
  }

  private void validateFrozen(SourceGate gate, Map<String, Object> pending) {
    wire.lockSourceGate(gate, false);
    var source = source(pending.get("source_binding").toString(), true);
    var observation = observation(source, gate);
    var local =
        registration(
            gate.connection().getRealm(),
            gate.connection().getNode(),
            observation.getSource().getRegistration().getLocal());
    checkRegistration(local, observation.getSource().getRegistration());
    boolean contact =
        "first_contact"
            .equals(
                NetworkJson.parse(pending.get("request_json").toString()).path("kind").asString());
    check(
        pending
            .get("source_fence_json")
            .equals(
                fence(
                    source,
                    local,
                    contact
                        ? node(gate.connection().getRealm(), gate.connection().getNode())
                        : null)));
    check(
        pending
            .get("target_fence_json")
            .equals(
                NetworkJson.canonical(
                    target(NetworkJson.parse(pending.get("request_json").toString()).path("to")))));
    var message = (ObjectNode) NetworkJson.parse(pending.get("message_json").toString());
    check(Instant.parse(message.path("expires_at").asString()).isAfter(clock.instant()));
  }

  private SubmitOutcome reconcile(SourceGate gate, Map<String, Object> pending, boolean close) {
    var request = NetworkJson.parse(pending.get("request_json").toString());
    lockNodes(
        gate.connection().getRealm(),
        gate.connection().getNode(),
        request.path("to").path("node").asString());
    lockThread(
        uuid(
            NetworkJson.parse(pending.get("message_json").toString())
                .path("thread_id")
                .asString()));
    var current =
        jdbc.queryForMap(
            "SELECT * FROM collab.network_submit WHERE tenant_id=? AND id=? FOR UPDATE",
            tenant(),
            pending.get("id"));
    var saved = outcome(current);
    if (saved.terminal()) return saved;
    if (close || reservationExpired(current)) return reject(current);
    try {
      validateFrozen(gate, current);
    } catch (AurigaException invalid) {
      return reject(current);
    }
    return saved;
  }

  static boolean cancelled() {
    return Thread.currentThread().isInterrupted() || io.grpc.Context.current().isCancelled();
  }

  private boolean reservationExpired(Map<String, Object> row) {
    return !(row.get("reservation_until") instanceof Timestamp until)
        || !until.toInstant().isAfter(clock.instant());
  }

  private SubmitOutcome reject(Map<String, Object> row) {
    check(
        jdbc.update(
                "UPDATE collab.network_submit SET failure_code='network.conflict',reservation_until=NULL WHERE tenant_id=? AND id=? AND result_json IS NULL AND failure_code IS NULL",
                tenant(),
                row.get("id"))
            == 1);
    row.put("failure_code", NetworkErrors.CONFLICT.code());
    row.put("reservation_until", null);
    return outcome(row);
  }

  static SubmitOutcome outcome(Map<String, Object> row) {
    return new SubmitOutcome((String) row.get("result_json"), row.get("failure_code") != null);
  }

  record SubmitOutcome(String json, boolean rejected) {
    boolean terminal() {
      return json != null || rejected;
    }

    String replay() {
      if (rejected) throw new AurigaException(NetworkErrors.CONFLICT);
      return json;
    }
  }

  private Map<String, Object> source(String binding, boolean lock) {
    var rows =
        jdbc.queryForList(
            """
        SELECT b.*,l.realm,l.node_id,l.registration_id,l.stopped,l.head_binding,
          l.stop_version AS current_stop_version,l.permission_version AS current_permission_version
        FROM collab.network_source_binding b JOIN collab.network_source_lineage l ON l.tenant_id=b.tenant_id AND l.id=b.lineage_id
        WHERE b.tenant_id=? AND b.source_binding=?
        """
                + (lock ? " FOR UPDATE OF b,l" : ""),
            tenant(),
            binding);
    check(rows.size() == 1);
    return rows.getFirst();
  }

  private GetAgentSourceResponse observation(Map<String, Object> row, SourceGate gate) {
    try {
      check(
          !Boolean.TRUE.equals(row.get("stopped"))
              && row.get("source_binding").equals(row.get("head_binding"))
              && Objects.equals(row.get("stop_version"), row.get("current_stop_version"))
              && Objects.equals(
                  row.get("permission_version"), row.get("current_permission_version"))
              && row.get("valid_until") instanceof Timestamp time
              && time.toInstant().isAfter(clock.instant())
              && ((Number) row.get("epoch")).longValue() == gate.target().epoch()
              && Objects.equals(row.get("boot_id"), gate.before().get("local_boot_id"))
              && Arrays.equals(
                  (byte[]) row.get("observation_connection"), gate.connection().toByteArray()));
      var response = GetAgentSourceResponse.parseFrom((byte[]) row.get("observation"));
      check(
          response.hasSource()
              && response.hasLineageStopped()
              && !response.getLineageStopped()
              && response.getConnection().equals(gate.connection())
              && response.getSource().getSourceBinding().equals(row.get("source_binding"))
              && response.getSource().getState()
                  == NetworkAgentSourceState.NETWORK_AGENT_SOURCE_STATE_ACTIVE
              && response.getSource().getScope()
                  == NetworkAgentSourceScope.NETWORK_AGENT_SOURCE_SCOPE_DURABLE_UNICAST_SEND
              && response.getPolicyRevision() != 0);
      return response;
    } catch (com.google.protobuf.InvalidProtocolBufferException | NullPointerException e) {
      throw new AurigaException(NetworkErrors.UNAUTHORIZED);
    }
  }

  private ObjectNode target(JsonNode address) {
    var node = node(address.path("realm").asString(), address.path("node").asString());
    var result = NetworkJson.object();
    result.set("node", snapshot(node));
    Boolean policy = (Boolean) node.get("receive_policy_enabled");
    if ("system".equals(address.path("type").asString())) {
      if (!Boolean.TRUE.equals(policy)) throw new AurigaException(NetworkErrors.TARGET_UNAVAILABLE);
      return result;
    }
    var registration =
        registration(
            address.path("realm").asString(),
            address.path("node").asString(),
            address.path("local").asString());
    if (policy == null) check(Boolean.TRUE.equals(registration.get("receive_enabled")));
    else if (!policy) throw new AurigaException(NetworkErrors.TARGET_UNAVAILABLE);
    result.set("registration", snapshot(registration));
    return result;
  }

  private Map<String, Object> registration(String realm, String node, String local) {
    var rows =
        jdbc.queryForList(
            "SELECT * FROM collab.network_local_registration WHERE tenant_id=? AND realm=? AND node_id=? AND local_id=? FOR UPDATE",
            tenant(),
            realm,
            node,
            new BigDecimal(local));
    check(rows.size() == 1);
    var r = rows.getFirst();
    check("registered".equals(r.get("status")) && "session".equals(r.get("address_type")));
    return r;
  }

  private static void checkRegistration(Map<String, Object> row, NetworkAgentSourceRegistration r) {
    check(
        row.get("id").toString().equals(r.getRegistrationId())
            && row.get("allocation_op_id").equals(r.getAllocationOpId())
            && row.get("allocation_fingerprint").equals(r.getAllocationFingerprint())
            && row.get("registration_revision")
                .toString()
                .equals(Long.toUnsignedString(r.getRegistrationRevision()))
            && row.get("realm").equals(r.getRealm())
            && row.get("node_id").equals(r.getNode())
            && row.get("local_id").toString().equals(r.getLocal())
            && "session".equals(r.getAddressType()));
  }

  private Map<String, Object> node(String realm, String node) {
    var row =
        jdbc.queryForMap(
            """
            SELECT realm,node_id,wire_binding_json,connection_epoch,wire_status,local_identity_status,
              local_boot_id,producer_epoch,receive_policy_enabled,receive_policy_version
            FROM collab.network_node WHERE tenant_id=? AND realm=? AND node_id=?
            """,
            tenant(),
            realm,
            node);
    check(
        "ready".equals(row.get("wire_status"))
            && "healthy".equals(row.get("local_identity_status"))
            && row.get("wire_binding_json") != null);
    return row;
  }

  void lockNodes(String realm, String source, String target) {
    var rows =
        jdbc.queryForList(
            "SELECT node_id FROM collab.network_node WHERE tenant_id=? AND realm=? AND node_id IN (?,?) ORDER BY node_id FOR UPDATE",
            tenant(),
            realm,
            source,
            target);
    check(rows.size() == (source.equals(target) ? 1 : 2));
  }

  private static NetworkAuthorityConnection targetConnection(JsonNode node) {
    return NetworkMailboxWireService.recordedConnection(node.path("wire_binding_json").asString());
  }

  private static String fence(
      Map<String, Object> source,
      Map<String, Object> registration,
      Map<String, Object> contactNode) {
    var result = NetworkJson.object();
    if (contactNode != null) {
      if (!Boolean.TRUE.equals(contactNode.get("receive_policy_enabled")))
        throw new AurigaException(NetworkErrors.CONTACT_DENIED);
      result.put("receive_policy_version", contactNode.get("receive_policy_version").toString());
    }
    result.set("source", snapshot(source));
    result.set("registration", snapshot(registration));
    return NetworkJson.canonical(result);
  }

  static ObjectNode snapshot(Map<String, Object> row) {
    var result = NetworkJson.object();
    row.forEach(
        (key, value) -> {
          if (value == null) result.putNull(key);
          else
            result.put(
                key,
                value instanceof byte[] bytes
                    ? Base64.getEncoder().encodeToString(bytes)
                    : value instanceof Timestamp time
                        ? time.toInstant().toString()
                        : value.toString());
        });
    return result;
  }

  private void lockThread(UUID thread) {
    jdbc.queryForList(
        "SELECT pg_advisory_xact_lock(hashtextextended(?,0))", tenant() + "/" + thread);
  }

  private String nextSequence(UUID thread) {
    return jdbc.queryForObject(
        "SELECT coalesce(max((message_json::jsonb->>'thread_sequence')::numeric),0)+1 FROM collab.network_message WHERE tenant_id=? AND thread_id=?",
        String.class,
        tenant(),
        thread);
  }

  private static UUID tenant() {
    return TenantContext.require();
  }

  private static UUID uuid(String value) {
    try {
      return UUID.fromString(value);
    } catch (IllegalArgumentException e) {
      throw new AurigaException(NetworkErrors.PROTOCOL_ERROR);
    }
  }

  private static void check(boolean valid) {
    if (!valid) throw new AurigaException(NetworkErrors.CONFLICT);
  }
}
