package auriga.collab.app;

import auriga.collab.api.*;
import auriga.collab.grpc.*;
import auriga.common.error.*;
import auriga.common.persistence.TenantTransactionManager;
import auriga.contracts.iam.v1.*;
import java.time.*;
import java.util.*;
import java.util.function.Supplier;

/** Routes native session messages with the recorded binding of each recipient. */
public final class SharedMessageSource extends NetworkSourceGrpcAuthority {
  record Native(SharedMessageContext context, Instant until) {}

  private final ScopedValue<Native> nativeContext = ScopedValue.newInstance();
  private final SharedMessageIamClient iam;
  private final NetworkLocalTargets locals;
  private final org.springframework.jdbc.core.JdbcTemplate jdbc;
  private final org.springframework.transaction.support.TransactionTemplate tx;

  public SharedMessageSource(
      SharedMessageIamClient iam, TenantTransactionManager manager, NetworkLocalTargets locals) {
    super(iam, manager, locals);
    this.iam = iam;
    this.locals = locals;
    jdbc = new org.springframework.jdbc.core.JdbcTemplate(manager.getDataSource());
    tx = new org.springframework.transaction.support.TransactionTemplate(manager);
  }

  <T> T withNative(SharedMessageContext c, Instant until, Supplier<T> action) {
    return ScopedValue.where(nativeContext, new Native(c, until)).call(action::get);
  }

  @Override
  public VerifiedConnection verifiedConnection(NetworkAuthorityConnection c) {
    NetworkAuthorityClient.binding(c);
    if (c.getSharedContextId().isEmpty()) throw new AurigaException(NetworkErrors.UNAUTHORIZED);
    var live = iam.read(c.getSharedContextId());
    if (!live.getRealm().equals(c.getRealm()) || !live.getNode().equals(c.getNode()))
      throw new AurigaException(NetworkErrors.UNAUTHORIZED);
    Instant until = Instant.parse(live.getExpiresAt());
    if (!nativeContext.isBound()
        || !nativeContext.get().context().getContextId().equals(c.getSharedContextId()))
      throw new AurigaException(NetworkErrors.UNAUTHORIZED);
    return new VerifiedConnection(
        Collections.min(List.of(until, nativeContext.get().until())), null);
  }

  @Override
  public Source currentSource(UUID tenant) {
    if (!nativeContext.isBound()) throw new AurigaException(CommonErrors.UNAVAILABLE);
    var n = nativeContext.get();
    var c = n.context();
    if (!tenant.toString().equals(c.getBinding().getTenantId())
        || !n.until().isAfter(Instant.now())) throw new AurigaException(NetworkErrors.UNAUTHORIZED);
    return new Source(
        c.getRealm(),
        c.getNode(),
        "1",
        "session",
        "agent",
        c.getBinding().getMemberId(),
        "协作来源",
        null,
        Instant.now(),
        c.getSourceBinding(),
        Long.toUnsignedString(c.getSourceRevision()),
        Long.toUnsignedString(c.getPolicyRevision()),
        n.until());
  }

  @Override
  public String resolveTargetType(UUID tenant, String realm, String node, String local) {
    if (!iam.active(realm, node)) throw new AurigaException(NetworkErrors.UNAUTHORIZED);
    var found = locals.lookup(tenant, realm, node, local);
    if (found == null
        || !realm.equals(found.realm())
        || !node.equals(found.node())
        || !local.equals(found.local())
        || !"session".equals(found.type())) throw new AurigaException(NetworkErrors.UNAUTHORIZED);
    return found.type();
  }

  @Override
  public Instant authorizeDelivery(
      UUID tenant, String messageJson, String sourceJson, String node) {
    var message = NetworkJson.parse(messageJson);
    var source = NetworkJson.parse(sourceJson);
    NetworkSchemas.validate("Message", message);
    NetworkSchemas.validate("SourceContext", source);
    var from = message.path("from");
    var to = message.path("to");
    if (!nativeContext.isBound()) throw new AurigaException(NetworkErrors.UNAUTHORIZED);
    var subject = nativeContext.get().context();
    String realm = to.path("realm").asString();
    String local = to.path("local").asString();
    boolean fromNative = subject.getNode().equals(from.path("node").asString());
    boolean toNative = subject.getNode().equals(node);
    if (!tenant.toString().equals(subject.getBinding().getTenantId())
        || !subject.getRealm().equals(realm)
        || !realm.equals(from.path("realm").asString())
        || (!fromNative && !toNative)
        || !"session".equals(from.path("type").asString())
        || !local.matches("[1-9][0-9]{0,19}")
        || new java.math.BigInteger(local).bitLength() > 64
        || !"session".equals(to.path("type").asString())
        || !node.equals(to.path("node").asString())
        || !"unicast".equals(message.path("message_class").asString()))
      throw new AurigaException(NetworkErrors.UNAUTHORIZED);
    var association = recipient(tenant, realm, node, local, false);
    var connection = NetworkMailboxWireService.recordedConnection(association.wireBinding());
    if (!realm.equals(connection.getRealm())
        || !node.equals(connection.getNode())
        || (toNative && !subject.getContextId().equals(connection.getSharedContextId())))
      throw new AurigaException(NetworkErrors.UNAUTHORIZED);
    var allowedUntil = iam.authorize(connection, messageJson, sourceJson);
    if (!association.equals(recipient(tenant, realm, node, local, true)))
      throw new AurigaException(NetworkErrors.CONFLICT);
    return Collections.min(List.of(allowedUntil, nativeContext.get().until()));
  }

  private record Recipient(
      String wireBinding,
      long epoch,
      UUID registration,
      java.math.BigDecimal revision,
      long receiveVersion) {}

  private Recipient recipient(UUID tenant, String realm, String node, String local, boolean lock) {
    String query =
        """
        SELECT n.wire_binding_json, n.connection_epoch, l.id, l.registration_revision, l.receive_version
        FROM collab.network_local_registration l
        JOIN collab.network_node n ON n.tenant_id=l.tenant_id AND n.realm=l.realm AND n.node_id=l.node_id
        WHERE l.tenant_id=? AND l.realm=? AND l.node_id=? AND l.local_id=?::numeric
          AND l.status='registered' AND l.address_type='session' AND l.receive_enabled
          AND n.local_identity_status='healthy' AND n.wire_status='ready'
        """;
    return tx.execute(
        s -> {
          if (lock)
            jdbc.queryForList(
                "SELECT node_id FROM collab.network_node WHERE tenant_id=? AND realm=? AND node_id=? FOR UPDATE",
                tenant,
                realm,
                node);
          var registered =
              jdbc.query(
                  lock ? query + " FOR UPDATE OF l" : query,
                  (row, index) ->
                      new Recipient(
                          row.getString("wire_binding_json"),
                          row.getLong("connection_epoch"),
                          row.getObject("id", UUID.class),
                          row.getBigDecimal("registration_revision"),
                          row.getLong("receive_version")),
                  tenant,
                  realm,
                  node,
                  local);
          if (registered.size() != 1 || registered.getFirst().wireBinding() == null)
            throw new AurigaException(NetworkErrors.UNAUTHORIZED);
          return registered.getFirst();
        });
  }
}
