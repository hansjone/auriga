package auriga.workspace.api;

import auriga.contracts.org.v1.Member;
import java.util.UUID;

/** Look up current membership within the tenant before issuing a cloud grant. */
@FunctionalInterface
public interface WorkspaceInputs {
  Member member(UUID tenant, UUID account);
}
