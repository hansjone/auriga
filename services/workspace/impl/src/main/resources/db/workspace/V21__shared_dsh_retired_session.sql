-- A forced stop withdraws execution authority but preserves verifiable history ownership.
-- This table is deliberately not part of the active registration or lookup path.
CREATE TABLE shared_dsh_retired_session (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  placement_id uuid NOT NULL,
  binding bytea NOT NULL,
  retired_at bigint NOT NULL CHECK (retired_at >= 0),
  FOREIGN KEY (tenant_id, placement_id) REFERENCES shared_dsh_placement(tenant_id, id)
);
CREATE INDEX shared_dsh_retired_session_placement ON shared_dsh_retired_session(tenant_id, placement_id);
SELECT auriga_enable_tenant_rls('shared_dsh_retired_session');
