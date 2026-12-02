-- auriga:destructive
-- Queued deletion, uniqueness and the recovery state vocabulary change at this floor.
ALTER TABLE shared_dsh_legacy_purge
    ADD COLUMN phase text NOT NULL DEFAULT 'preparing' CHECK (phase IN ('preparing','awaiting-entry','queued','confirmed','failed')),
    ADD COLUMN inherited_job boolean NOT NULL DEFAULT false,
    ADD COLUMN confirmed_by uuid,
    ADD COLUMN confirmed_at bigint,
    ADD COLUMN confirmed_epoch bigint,
    ADD COLUMN confirmed_revision bigint,
    ADD COLUMN confirmed_auth_generation bigint,
    ADD COLUMN entry_ticket_id uuid;
ALTER TABLE shared_dsh_open ADD COLUMN auth_generation bigint;
ALTER TABLE shared_dsh_operation ADD COLUMN legacy_cleanup_reserved boolean NOT NULL DEFAULT false;
ALTER TABLE workspace_job DROP CONSTRAINT workspace_job_kind_check;
ALTER TABLE workspace_job ADD CONSTRAINT workspace_job_kind_check
    CHECK (kind IN ('wake','restart','delete','legacy-purge'));
ALTER TABLE shared_dsh_empty_pool_recovery
    ADD COLUMN expires_at bigint NOT NULL DEFAULT 0,
    ADD COLUMN last_dispatch_at bigint;
ALTER TABLE shared_dsh_empty_pool_recovery DROP CONSTRAINT shared_dsh_empty_pool_recovery_state_check;
ALTER TABLE shared_dsh_empty_pool_recovery ADD CONSTRAINT shared_dsh_empty_pool_recovery_state_check
    CHECK (state IN ('stopping','preparing','committing','succeeded','expired','superseded'));

-- Service owners are subject to FORCE RLS. Capture the registered tenants once using the
-- platform directory, then backfill each tenant under exactly the runtime isolation policy.
DO $migration$
DECLARE previous_setting text := current_setting('auriga.tenant_id', true);
        tenants uuid[];
        tenant uuid;
BEGIN
    PERFORM set_config('auriga.tenant_id','00000000-0000-0000-0000-000000000000',true);
    SELECT ARRAY(SELECT DISTINCT resource_tenant FROM workspace_registry WHERE kind='tenant') INTO tenants;
    FOREACH tenant IN ARRAY tenants LOOP
        PERFORM set_config('auriga.tenant_id',tenant::text,true);
        UPDATE workspace_job j SET kind='legacy-purge'
        FROM shared_dsh_legacy_purge q WHERE q.tenant_id=tenant AND j.tenant_id=q.tenant_id
            AND j.instance_id=q.legacy_instance_id AND j.generation=q.stopped_generation+1 AND j.kind='delete';
        UPDATE shared_dsh_legacy_purge q SET inherited_job=true WHERE q.tenant_id=tenant AND EXISTS
            (SELECT 1 FROM workspace_job j WHERE j.tenant_id=q.tenant_id AND j.instance_id=q.legacy_instance_id
             AND j.generation=q.stopped_generation+1 AND j.kind='legacy-purge');

        -- A previous deployment may already have accepted another active switch after it recorded
        -- the first switch as succeeded. Do not steal that placement from the later operation.
        UPDATE shared_dsh_operation o SET state='failed',failure_code='revoked',recovery_pending=false
        FROM shared_dsh_legacy_purge q JOIN instance i ON i.tenant_id=q.tenant_id AND i.id=q.legacy_instance_id
        WHERE q.tenant_id=tenant AND o.tenant_id=q.tenant_id AND o.id=q.operation_id AND o.state='succeeded'
            AND NOT (i.deleted AND i.purge_data AND i.phase='absent' AND i.deletion_event_sent
                     AND i.observed_generation=i.generation AND i.generation=q.stopped_generation+1)
            AND (EXISTS (SELECT 1 FROM shared_dsh_operation other WHERE other.tenant_id=o.tenant_id
                     AND other.placement_id=o.placement_id AND other.id<>o.id AND other.state NOT IN ('succeeded','failed'))
                 OR NOT EXISTS (SELECT 1 FROM shared_dsh_placement p JOIN shared_dsh_maintenance m
                     ON m.tenant_id=p.tenant_id AND m.member_id=p.member_id AND m.operation_id=o.id
                     WHERE p.tenant_id=o.tenant_id AND p.id=o.placement_id AND p.pool_id=o.target_pool));
        UPDATE shared_dsh_legacy_purge q SET phase=CASE
            WHEN o.state='failed' THEN 'failed'
            WHEN i.deleted AND i.purge_data AND i.phase='absent' AND i.deletion_event_sent
                AND i.observed_generation=i.generation AND i.generation=q.stopped_generation+1 THEN 'confirmed'
            WHEN EXISTS (SELECT 1 FROM workspace_job j WHERE j.tenant_id=q.tenant_id AND j.instance_id=q.legacy_instance_id
                AND j.kind='legacy-purge' AND j.generation=q.stopped_generation+1 AND j.failed) THEN 'failed'
            WHEN p.state='ready' THEN 'awaiting-entry' ELSE 'preparing' END
        FROM shared_dsh_operation o JOIN shared_dsh_placement p ON p.tenant_id=o.tenant_id AND p.id=o.placement_id,
            instance i
        WHERE q.tenant_id=tenant AND o.tenant_id=q.tenant_id AND o.id=q.operation_id
            AND i.tenant_id=q.tenant_id AND i.id=q.legacy_instance_id AND i.node_id=q.node_id;
        UPDATE shared_dsh_operation o SET state='succeeded',failure_code=NULL
        FROM shared_dsh_legacy_purge q WHERE q.tenant_id=tenant AND o.tenant_id=q.tenant_id AND o.id=q.operation_id
            AND o.state='preparing' AND o.action='prepare-empty';
        UPDATE shared_dsh_operation o SET legacy_cleanup_reserved=true
        FROM shared_dsh_legacy_purge q WHERE q.tenant_id=tenant AND o.tenant_id=q.tenant_id AND o.id=q.operation_id
            AND o.state='succeeded' AND q.phase<>'confirmed';
        UPDATE shared_dsh_maintenance m SET
            state=CASE WHEN o.state='failed' THEN 'blocked' WHEN q.phase='confirmed' THEN 'succeeded' ELSE 'accepted' END,
            failure_code=CASE WHEN o.state='failed' THEN coalesce(o.failure_code,m.failure_code) ELSE m.failure_code END
        FROM shared_dsh_legacy_purge q JOIN shared_dsh_operation o ON o.tenant_id=q.tenant_id AND o.id=q.operation_id
        WHERE q.tenant_id=tenant AND m.tenant_id=q.tenant_id AND m.operation_id=q.operation_id;
        UPDATE shared_dsh_empty_pool_recovery r SET expires_at=s.created_at+1800
        FROM shared_dsh_pool_stop s WHERE r.tenant_id=tenant AND s.tenant_id=r.tenant_id AND s.id=r.stop_id;
    END LOOP;
    PERFORM set_config('auriga.tenant_id',coalesce(previous_setting,''),true);
END $migration$;

-- Old Workspace still fences and inserts a normal operation in a single transaction. This
-- constraint rejects that insertion and rolls back its fence until post-switch cleanup ends.
DROP INDEX shared_dsh_one_operation;
CREATE UNIQUE INDEX shared_dsh_one_operation ON shared_dsh_operation(tenant_id,placement_id)
    WHERE state NOT IN ('succeeded','failed') OR legacy_cleanup_reserved;
DROP INDEX shared_dsh_one_empty_pool_recovery;
CREATE UNIQUE INDEX shared_dsh_one_empty_pool_recovery ON shared_dsh_empty_pool_recovery(tenant_id,pool_id)
    WHERE state IN ('stopping','preparing','committing');
