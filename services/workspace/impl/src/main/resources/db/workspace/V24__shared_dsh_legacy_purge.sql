-- Explicit, scoped approval to build a fresh shared workspace instead of archiving legacy data.
CREATE TABLE shared_dsh_legacy_purge (
  tenant_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  legacy_instance_id uuid NOT NULL,
  node_id uuid NOT NULL,
  stopped_generation bigint NOT NULL CHECK (stopped_generation > 0),
  actor_id uuid NOT NULL,
  requested_at bigint NOT NULL,
  PRIMARY KEY (tenant_id, operation_id),
  FOREIGN KEY (tenant_id, operation_id) REFERENCES shared_dsh_operation(tenant_id, id)
);
SELECT auriga_enable_tenant_rls('shared_dsh_legacy_purge');
