package auriga.workspace.api;

import auriga.contracts.node.v1.*;
import java.util.UUID;

/**
 * Trusted service boundary. Adapters authenticate callers and bind TenantContext before invocation.
 */
public interface SharedDshAuthority {
  record Placement(SharedDshBinding binding, String state, long authGeneration) {}

  record Entry(Placement placement, UUID runtimeSession) {}

  Placement resolve(UUID member, UUID placement, UUID platformSession);

  /** Resolve the exact host of a system network lease, including current pool ownership. */
  default Placement resolveNetwork(UUID member, UUID placement, UUID session, UUID host) {
    return null;
  }

  default Entry resolveEntry(UUID member, UUID placement, UUID browserSession) {
    return new Entry(resolve(member, placement, browserSession), browserSession);
  }

  SharedDshSessionBinding register(SharedDshSessionBinding binding, String parentSessionId);

  long revoke(SharedDshRevocation revocation);

  SharedDshResourceView resourceView(SharedDshBinding binding);

  long reportResource(SharedDshResourceReport report);

  /**
   * Live IAM/member/resource authority; exceptions fail closed, never use push caches as authority.
   */
  interface Inputs {
    void requireMember(UUID tenant, UUID member);

    void requireSession(UUID tenant, UUID member, UUID platformSession);

    String authorizationSetDigest(UUID tenant, UUID member);

    SharedDshResourceView resourceView(SharedDshBinding binding);

    /** Recheck live IAM admin session, permission and strict 600-second step-up. */
    void requirePlacementWrite(UUID tenant, UUID actor, UUID adminSession, long now);
  }

  /** Resource-owned, live authorization for a shared pool and its individual placements. */
  interface ResourceInputs {
    String authorizationSetDigest(UUID tenant, UUID member);

    SharedDshResourceView resourceView(SharedDshBinding binding);
  }
}
