CREATE TABLE org.department (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 1024),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, provider_id, id)
);
SELECT org.auriga_enable_tenant_rls('org.department');
-- Full names can exceed the btree key limit. Compare under the tenant group lock.
CREATE INDEX department_provider ON org.department (tenant_id, provider_id);

ALTER TABLE org.uac_employee_binding
  ADD COLUMN department_id uuid,
  ADD COLUMN department_generation bigint NOT NULL DEFAULT 0,
  ADD FOREIGN KEY (tenant_id, provider_id, department_id)
    REFERENCES org.department(tenant_id, provider_id, id);
CREATE INDEX employee_department ON org.uac_employee_binding (tenant_id, department_id, account_id);

CREATE TABLE org.group_department (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  group_id uuid NOT NULL,
  department_id uuid NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, group_id, department_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES org."group"(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, department_id) REFERENCES org.department(tenant_id, id)
);
SELECT org.auriga_enable_tenant_rls('org.group_department');
CREATE INDEX department_groups ON org.group_department (tenant_id, department_id);

-- Existing assignments and invitations remain independent of department rules.
ALTER TABLE org.group_member ADD COLUMN manual boolean NOT NULL DEFAULT true;
