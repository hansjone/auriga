-- A confirmed stop is a prerequisite, not restart authority. Persist a separate
-- recovery request and the exact stop and member snapshot it was based on.
CREATE TABLE shared_dsh_pool_recovery_request (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  pool_id uuid NOT NULL,
  stop_id uuid NOT NULL,
  node_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  requested_at bigint NOT NULL CHECK (requested_at >= 0),
  stop_receipt bytea NOT NULL,
  member_snapshot jsonb NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, pool_id, stop_id),
  FOREIGN KEY (tenant_id, pool_id) REFERENCES shared_dsh_pool(tenant_id, id)
);
SELECT auriga_enable_tenant_rls('shared_dsh_pool_recovery_request');
