-- Legacy boot IDs predate per-session registration. Keep them as replay fences.
ALTER TABLE iam.platform_system_agent_join
  ADD COLUMN session_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  ADD COLUMN placement_epoch bigint NOT NULL DEFAULT 0 CHECK (placement_epoch >= 0),
  DROP CONSTRAINT platform_system_agent_join_pkey,
  ADD PRIMARY KEY (tenant_id, agent_id, boot_id, session_id);
