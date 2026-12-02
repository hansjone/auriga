-- Copy-only evidence, independent from shared pool archive/reset and live admission.
CREATE TABLE shared_dsh_legacy_archive (
  tenant_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  intent bytea NOT NULL,
  digest text NOT NULL CHECK (digest ~ '^sha256:[0-9a-f]{64}$'),
  recorded_at bigint NOT NULL CHECK (recorded_at >= 0),
  PRIMARY KEY (tenant_id, operation_id),
  FOREIGN KEY (tenant_id, operation_id) REFERENCES shared_dsh_operation(tenant_id, id)
);
SELECT auriga_enable_tenant_rls('shared_dsh_legacy_archive');

CREATE TABLE shared_dsh_legacy_archive_request (
  tenant_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  node_id uuid NOT NULL,
  intent bytea NOT NULL,
  expires_at bigint NOT NULL,
  next_attempt_at bigint NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  PRIMARY KEY (tenant_id, operation_id),
  FOREIGN KEY (tenant_id, operation_id) REFERENCES shared_dsh_operation(tenant_id, id)
);
CREATE INDEX shared_dsh_legacy_archive_request_node ON shared_dsh_legacy_archive_request(tenant_id, node_id, operation_id);
SELECT auriga_enable_tenant_rls('shared_dsh_legacy_archive_request');
