-- auriga:destructive Replaces the generated task session column and retires the old dedicated identity contract.
CREATE TABLE iam.platform_system_agent (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('headquarters')),
  runtime_session uuid NOT NULL UNIQUE,
  placement_id uuid,
  instance_id uuid,
  message_context_id uuid UNIQUE,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, runtime_session),
  UNIQUE (role),
  CHECK ((placement_id IS NULL) = (instance_id IS NULL)),
  FOREIGN KEY (tenant_id, message_context_id) REFERENCES iam.shared_message_context(tenant_id, id)
);
SELECT iam.auriga_enable_tenant_rls('iam.platform_system_agent');

-- Preserve the original login-session FK for member tasks. System tasks reference their
-- own stable subject and execution session, so a login session can never satisfy the FK.
ALTER TABLE iam.shared_task DROP COLUMN platform_session_id;
ALTER TABLE iam.shared_task
  ADD COLUMN platform_session_id uuid GENERATED ALWAYS AS (
    CASE WHEN data->>'systemAgent' IS DISTINCT FROM 'true'
      THEN (data->'binding'->>'platformSessionId')::uuid END
  ) STORED,
  ADD COLUMN system_agent_id uuid GENERATED ALWAYS AS (
    CASE WHEN data->>'systemAgent'='true' THEN (data->'binding'->>'memberId')::uuid END
  ) STORED,
  ADD COLUMN system_runtime_session uuid GENERATED ALWAYS AS (
    CASE WHEN data->>'systemAgent'='true' THEN (data->'binding'->>'platformSessionId')::uuid END
  ) STORED,
  ADD FOREIGN KEY (tenant_id, platform_session_id) REFERENCES iam.session(tenant_id,id),
  ADD FOREIGN KEY (tenant_id, system_agent_id, system_runtime_session)
    REFERENCES iam.platform_system_agent(tenant_id,id,runtime_session),
  ADD CHECK (
    (platform_session_id IS NOT NULL AND system_agent_id IS NULL AND system_runtime_session IS NULL)
    OR
    (platform_session_id IS NULL AND system_agent_id IS NOT NULL AND system_runtime_session IS NOT NULL)
  );

CREATE TABLE iam.platform_system_agent_operator (
  tenant_id uuid NOT NULL,
  handle uuid PRIMARY KEY,
  agent_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  admin_session uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, agent_id) REFERENCES iam.platform_system_agent(tenant_id, id),
  FOREIGN KEY (tenant_id, admin_session) REFERENCES iam.session(tenant_id, id)
);
CREATE INDEX platform_system_agent_operator_expiry
  ON iam.platform_system_agent_operator(tenant_id, expires_at);
SELECT iam.auriga_enable_tenant_rls('iam.platform_system_agent_operator');

CREATE TABLE iam.platform_system_agent_join (
  tenant_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  boot_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, agent_id, boot_id),
  UNIQUE (tenant_id, operation_id),
  FOREIGN KEY (tenant_id, agent_id) REFERENCES iam.platform_system_agent(tenant_id, id)
);
SELECT iam.auriga_enable_tenant_rls('iam.platform_system_agent_join');
