-- auriga:destructive
-- Existing queued deletions are reclassified and the accepted job/state values change.
-- A successful target entry and a separate administrator confirmation precede irreversible cleanup.
ALTER TABLE shared_dsh_legacy_purge
    ADD COLUMN phase text NOT NULL DEFAULT 'preparing' CHECK (phase IN ('preparing','awaiting-entry','queued','confirmed','failed')),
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
-- The old placement machine must see the completed placement switch, independently
-- of the new maintenance finalizer. Only matching original-node ABSENT proves cleanup.
UPDATE shared_dsh_legacy_purge q SET phase=CASE
    WHEN i.deleted AND i.purge_data AND i.phase='absent' AND i.deletion_event_sent
      AND i.observed_generation=i.generation AND i.generation=q.stopped_generation+1 THEN 'confirmed'
    WHEN p.state='ready' THEN 'awaiting-entry' ELSE 'preparing' END
FROM shared_dsh_operation o JOIN shared_dsh_placement p ON p.tenant_id=o.tenant_id AND p.id=o.placement_id,
    instance i
WHERE o.tenant_id=q.tenant_id AND o.id=q.operation_id AND i.tenant_id=q.tenant_id
    AND i.id=q.legacy_instance_id AND i.node_id=q.node_id;
UPDATE shared_dsh_operation o SET state='succeeded',failure_code=NULL
FROM shared_dsh_legacy_purge q WHERE o.tenant_id=q.tenant_id AND o.id=q.operation_id
    AND o.state='preparing' AND o.action='prepare-empty';
UPDATE shared_dsh_maintenance m SET state=CASE WHEN q.phase='confirmed' THEN 'succeeded' ELSE 'accepted' END
FROM shared_dsh_legacy_purge q WHERE m.tenant_id=q.tenant_id AND m.operation_id=q.operation_id;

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
