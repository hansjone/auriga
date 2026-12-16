package auriga.iam.api;

import java.math.BigInteger;
import java.time.Instant;
import java.util.Map;

/**
 * N1 network identity and organization ceilings. Every call requires a business TenantContext. IDs
 * on this API are canonical unsigned decimal strings; display addresses use hexadecimal. An allowed
 * decision is only an organization ceiling: collab must still check relationships, reserve quotas
 * transactionally, and the plugins must authorize their own local sessions.
 */
public interface NetworkAuthority {
  /**
   * For a system endpoint the wire owner and device slots contain system-agent and endpoint UUIDs.
   */
  record Node(
      String realm, String node, String account, String device, boolean revoked, boolean system) {
    public Node(String realm, String node, String account, String device, boolean revoked) {
      this(realm, node, account, device, revoked, false);
    }

    public String systemAddress() {
      return "aur1:"
          + new BigInteger(realm).toString(16)
          + "."
          + new BigInteger(node).toString(16)
          + ".0";
    }
  }

  /** Per-call committed INSERT fact; never part of stable node or ticket identity. */
  record RegistrationOutcome(Node identity, boolean created) {}

  /** Redemption window and absolute connection deadline are separate, server-enforced bounds. */
  record Ticket(
      String ticket,
      Node identity,
      String serverAudience,
      Instant expiresAt,
      Instant connectionExpiresAt) {}

  /** The gateway signs the NATS User JWT, using precisely this identity and expiry. */
  record Connection(Node identity, String serverAudience, Instant expiresAt) {}

  /** Trusted Broker connection identity. No device tokens or raw network tickets. */
  record IngressBinding(
      String serverId, String clientId, String userNkey, String ingress, String account) {}

  enum Operation {
    CONNECT,
    SEND,
    RECEIVE,
    FIRST_CONTACT,
    BROADCAST
  }

  enum Sender {
    HUMAN,
    AGENT
  }

  /**
   * Supplied only by trusted gateway/collab, after authenticating the ingress and sender kind.
   * Broadcast is checked for EACH targetNode; counts describe the complete immutable snapshot, with
   * exactly one system recipient per node. Permission does not reserve rate/backlog quotas.
   */
  record Check(
      String realm,
      String sourceNode,
      String targetNode,
      String local,
      Sender sender,
      Operation operation,
      long bodyBytes,
      long targetNodes,
      long targetLocals) {}

  record Decision(boolean allowed, String reason, Map<Limit, Long> limits) {
    public Decision {
      limits = Map.copyOf(limits);
    }
  }

  /** Platform ceilings from network design section 10; rates/counters belong to collab. */
  enum Limit {
    PAYLOAD_BYTES(65536),
    BODY_BYTES(16384),
    CONNECTION_SECONDS(3600),
    ATOMIC_TARGET_NODES(32),
    ATOMIC_TARGET_LOCALS(256),
    GROUP_MEMBERS(1024),
    GROUP_NODES(256),
    BROADCAST_NODES(10000),
    BROADCAST_SOURCE_PER_MINUTE(1),
    BROADCAST_TENANT_PER_MINUTE(5),
    GROUP_SOURCE_PER_MINUTE(60),
    GROUP_SOURCE_BURST(10),
    GROUP_PER_MINUTE(300),
    FIRST_LOCAL_PER_MINUTE(5),
    FIRST_LOCAL_BURST(3),
    FIRST_LOCAL_PENDING(10),
    FIRST_LOCAL_TARGETS_HOUR(20),
    FIRST_LOCAL_TARGETS_DAY(40),
    FIRST_NODE_PER_MINUTE(10),
    FIRST_NODE_BURST(5),
    FIRST_NODE_PENDING(30),
    FIRST_NODE_TARGETS_HOUR(50),
    FIRST_NODE_TARGETS_DAY(100),
    FIRST_USER_PER_MINUTE(20),
    FIRST_USER_BURST(10),
    FIRST_USER_PENDING(60),
    FIRST_USER_TARGETS_HOUR(100),
    FIRST_USER_TARGETS_DAY(200),
    FIRST_NODE_TARGET_PER_MINUTE(5),
    FIRST_USER_TARGET_PER_MINUTE(5),
    FIRST_TARGET_PER_MINUTE(30),
    FIRST_TARGET_BURST(10),
    FIRST_NODE_TARGET_PENDING(1),
    FIRST_USER_TARGET_PENDING(3),
    FIRST_TARGET_PENDING(100),
    FIRST_TARGET_PENDING_BYTES(1048576),
    FIRST_COOLDOWN_SECONDS(86400),
    FIRST_PENDING_SECONDS(86400),
    NODE_BACKLOG_MESSAGES(10000),
    NODE_BACKLOG_BYTES(67108864),
    TENANT_BACKLOG_MESSAGES(100000),
    TENANT_BACKLOG_BYTES(1073741824);

    private final long value;

    Limit(long value) {
      this.value = value;
    }

    public long defaultValue() {
      return value;
    }
  }

  record Configuration(
      boolean enabled, boolean firstContact, boolean broadcast, Map<Limit, Long> limits) {
    public Configuration {
      limits = Map.copyOf(limits);
    }
  }

  /** Idempotent per native device credential. A reinstall/clone must enroll a NEW credential. */
  Node register(String deviceAccessToken);

  /**
   * Returns only after the final registration transaction commits. Existing nodes, retries and
   * concurrent losers return created=false. Implementations without this fact must report
   * unsupported; they must not infer it from an identity-only registration or replay historical
   * true. HTTPS maps unsupported to common.unavailable without calling the identity-only method.
   */
  default RegistrationOutcome registerWithOutcome(String deviceAccessToken) {
    throw new UnsupportedOperationException("Committed registration outcome unavailable");
  }

  /** Bind a desktop installation only after verifying a proof for the current login. */
  default RegistrationOutcome registerInstallation(
      String accessToken, String publicKey, String signature) {
    throw new UnsupportedOperationException("Desktop installation registration unavailable");
  }

  Ticket prepare(String deviceAccessToken, String node, String serverAudience);

  /**
   * Exact svc:ai-gateway only. The audience MUST come from the verified Broker callout. A known
   * ticket is consumed even when the supplied node/device/audience binding is rejected. The exact
   * ingress binding is committed before returning a grant.
   */
  Connection redeem(
      String ticket, String node, String device, String serverAudience, IngressBinding binding);

  /** Exact svc:ai-gateway / svc:collab only; revoked or unknown has the same denied response. */
  Decision check(Check request);

  /** Online query for gateway KICK reconciliation; rechecks backing session/account/device. */
  boolean active(String realm, String node);

  record NodeReference(String realm, String node) {}

  /** At most 10000 nodes in the current business tenant, queried as a set. */
  Map<NodeReference, Boolean> activeBatch(java.util.List<NodeReference> nodes);

  /** HQ admin + iam.network.manage only; changes are audited in the business transaction. */
  void configure(Configuration configuration);

  void nodePolicy(String sourceNode, String targetNode, boolean allowed);

  void grant(String node, Sender sender, String local, Operation operation, Instant expiresAt);

  void withdraw(String node, Sender sender, String local, Operation operation);

  void revoke(String node);
}
