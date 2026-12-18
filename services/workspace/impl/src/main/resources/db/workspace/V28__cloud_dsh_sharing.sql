-- NULL preserves the original unassigned / exclusive mode. An empty object is
-- shared mode with no portal access. Each member maps to the revision when
-- added so edits to peers do not invalidate that member's active tasks.
-- Keep one row lock for issuing credentials and fencing all authorization edits.
ALTER TABLE cloud_dsh_grant
    ADD COLUMN shared_revisions jsonb,
    ADD CONSTRAINT cloud_dsh_single_mode CHECK (
        shared_revisions IS NULL OR
        (member_id IS NULL AND jsonb_typeof(shared_revisions) = 'object')
    );
