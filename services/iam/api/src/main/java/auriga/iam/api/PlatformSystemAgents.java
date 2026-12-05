package auriga.iam.api;

import java.util.UUID;

/** Platform identities use a network partition for routing and never acquire a member account. */
public interface PlatformSystemAgents {
  record Agent(UUID subject, String role, UUID runtimeSession, UUID placement, UUID instance) {}

  Agent ensureHeadquarters();

  Agent find(UUID subject);

  Agent bindHeadquarters(UUID subject, UUID placement, UUID instance);

  UUID openHeadquarters(UUID subject);

  /** The browser handle is valid only while its issuing administrator remains authorized. */
  UUID resolveHeadquartersOperator(UUID subject, UUID handle);
}
