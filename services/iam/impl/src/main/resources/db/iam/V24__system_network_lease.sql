-- auriga:destructive Enforce the all-or-none system lease and its hosting node binding.
-- Service endpoints never use iam.account, iam.device or portal sessions.
ALTER TABLE iam.platform_system_network_address
  ADD COLUMN endpoint_id uuid UNIQUE,
  ADD COLUMN host_node uuid,
  ADD COLUMN bootstrap_id uuid UNIQUE,
  ADD COLUMN directory_profile jsonb,
  ADD COLUMN profile_version bigint NOT NULL DEFAULT 0 CHECK (profile_version >= 0),
  ADD COLUMN placement_epoch bigint,
  ADD COLUMN placement_revision bigint,
  ADD COLUMN expires_at timestamptz,
  ADD COLUMN registered boolean NOT NULL DEFAULT false,
  ADD COLUMN revoked boolean NOT NULL DEFAULT false,
  ADD CHECK (
    (endpoint_id IS NULL AND host_node IS NULL AND bootstrap_id IS NULL AND placement_epoch IS NULL AND placement_revision IS NULL
      AND expires_at IS NULL AND NOT registered)
    OR (endpoint_id IS NOT NULL AND host_node IS NOT NULL AND placement_epoch IS NOT NULL AND placement_epoch > 0
      AND placement_revision IS NOT NULL AND placement_revision > 0 AND expires_at IS NOT NULL)
  );
