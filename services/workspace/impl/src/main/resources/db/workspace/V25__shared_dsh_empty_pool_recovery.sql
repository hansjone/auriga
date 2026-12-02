-- Explicit admin authorization; platform must receive fresh trusted stop evidence before dispatch.
CREATE TABLE shared_dsh_empty_pool_recovery (
  tenant_id uuid NOT NULL,
  pool_id uuid NOT NULL,
  stop_id uuid NOT NULL,
  node_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  admin_session_id uuid NOT NULL,
  request_id uuid,
  intent bytea,
  state text NOT NULL CHECK (state IN ('stopping','preparing','committing','succeeded')),
  PRIMARY KEY (tenant_id, stop_id),
  UNIQUE (tenant_id, request_id),
  FOREIGN KEY (tenant_id, pool_id) REFERENCES shared_dsh_pool(tenant_id, id)
);
CREATE UNIQUE INDEX shared_dsh_one_empty_pool_recovery ON shared_dsh_empty_pool_recovery(tenant_id,pool_id)
 WHERE state <> 'succeeded';
SELECT auriga_enable_tenant_rls('shared_dsh_empty_pool_recovery');
