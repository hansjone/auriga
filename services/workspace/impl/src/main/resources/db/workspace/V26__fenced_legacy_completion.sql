-- auriga:destructive
-- Existing queued deletions are reclassified and the accepted job/state values change.
-- A successful target entry and a separate administrator confirmation precede irreversible cleanup.
ALTER TABLE shared_dsh_legacy_purge
    ADD COLUMN inherited_job boolean NOT NULL DEFAULT false,
    ADD COLUMN confirmed_by uuid,
    ADD COLUMN confirmed_at bigint,
    ADD COLUMN confirmed_epoch bigint,
    ADD COLUMN confirmed_revision bigint,
    ADD COLUMN entry_ticket_id uuid;
ALTER TABLE workspace_job DROP CONSTRAINT workspace_job_kind_check;
ALTER TABLE workspace_job ADD CONSTRAINT workspace_job_kind_check
    CHECK (kind IN ('wake','restart','delete','legacy-purge'));

-- Keep queued legacy work unavailable to a rolled-back Workspace or an older Agent.
UPDATE workspace_job j SET kind='legacy-purge'
FROM shared_dsh_legacy_purge q
WHERE j.tenant_id=q.tenant_id AND j.instance_id=q.legacy_instance_id
    AND j.generation=q.stopped_generation+1 AND j.kind='delete';

UPDATE shared_dsh_legacy_purge q SET inherited_job=true
WHERE EXISTS (SELECT 1 FROM workspace_job j WHERE j.tenant_id=q.tenant_id AND j.instance_id=q.legacy_instance_id
    AND j.generation=q.stopped_generation+1 AND j.kind='legacy-purge');
-- V24 could report success before the original node acknowledged deletion.
UPDATE shared_dsh_operation o SET state='preparing',failure_code=NULL
FROM shared_dsh_legacy_purge q JOIN instance i ON i.tenant_id=q.tenant_id AND i.id=q.legacy_instance_id
WHERE q.tenant_id=o.tenant_id AND q.operation_id=o.id AND q.inherited_job AND o.state='succeeded'
    AND NOT (i.phase='absent' AND i.deletion_event_sent AND i.observed_generation=q.stopped_generation+1);
UPDATE shared_dsh_maintenance m SET state='accepted'
FROM shared_dsh_legacy_purge q JOIN shared_dsh_operation o ON o.tenant_id=q.tenant_id AND o.id=q.operation_id
WHERE m.tenant_id=q.tenant_id AND m.operation_id=q.operation_id AND q.inherited_job AND o.state='preparing';

ALTER TABLE shared_dsh_empty_pool_recovery
    ADD COLUMN expires_at bigint NOT NULL DEFAULT 0,
    ADD COLUMN last_dispatch_at bigint;
UPDATE shared_dsh_empty_pool_recovery r SET expires_at=s.created_at+1800
FROM shared_dsh_pool_stop s WHERE s.tenant_id=r.tenant_id AND s.id=r.stop_id;
ALTER TABLE shared_dsh_empty_pool_recovery DROP CONSTRAINT shared_dsh_empty_pool_recovery_state_check;
ALTER TABLE shared_dsh_empty_pool_recovery ADD CONSTRAINT shared_dsh_empty_pool_recovery_state_check
    CHECK (state IN ('stopping','preparing','committing','succeeded','expired','superseded'));
DROP INDEX shared_dsh_one_empty_pool_recovery;
CREATE UNIQUE INDEX shared_dsh_one_empty_pool_recovery ON shared_dsh_empty_pool_recovery(tenant_id,pool_id)
    WHERE state IN ('stopping','preparing','committing');
