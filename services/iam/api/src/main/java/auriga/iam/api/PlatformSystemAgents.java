package auriga.iam.api;

import auriga.contracts.node.v1.SharedDshBinding;
import java.util.UUID;

/** Platform identities use a network partition for routing and never acquire a member account. */
public interface PlatformSystemAgents {
  record Agent(UUID subject, String role, UUID runtimeSession, UUID placement, UUID instance) {}

  record NetworkAddress(String realm, String node, String role) {}

  record NetworkLease(
      NetworkAddress address,
      UUID endpoint,
      UUID session,
      String origin,
      String token,
      long expiresAt,
      String bootstrapId) {
    @Override
    public String toString() {
      return "SystemNetworkLease[redacted]";
    }
  }

  java.util.function.Supplier<NetworkLease> acquireNetworkLease(
      UUID host, SharedDshBinding binding, java.util.Map<String, String> profile, String confirm);

  Agent ensureHeadquarters();

  Agent find(UUID subject);

  Agent bindHeadquarters(UUID subject, UUID placement, UUID instance);

  /** Used by Workspace after checking the current placement and leased hosting node. */
  NetworkAddress reserveNetworkAddress(SharedDshBinding binding);

  UUID openHeadquarters(UUID subject);

  /** The browser handle is valid only while its issuing administrator remains authorized. */
  UUID resolveHeadquartersOperator(UUID subject, UUID handle);
}
