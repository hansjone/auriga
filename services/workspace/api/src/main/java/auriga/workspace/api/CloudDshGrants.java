package auriga.workspace.api;

import auriga.contracts.workspace.v1.*;
import java.util.List;
import java.util.function.Supplier;

/**
 * Combined deployment only. IAM authenticates the actor and current maintenance authority before
 * entering Workspace. Workspace owns membership, grants and their audit trail.
 */
public interface CloudDshGrants {
  List<CloudGrant> list(CloudActor actor);

  CloudGrant check(CloudActor actor, CloudTarget target);

  CloudGrant set(SetAccessRequest request);

  RenameAgentResponse rename(RenameAgentRequest request);

  CloudGrant setSharing(SetSharingRequest request);

  /** Run only while this exact personal grant is held against revocation or reassignment. */
  <T> T withGrant(TaskIdentityRequest request, Supplier<T> issue);
}
