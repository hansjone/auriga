-- auriga:destructive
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

-- A downgraded SetAccess writes member_id even to revoke an already empty
-- assignment. Skip that write on shared rows, including NULL -> NULL. Its
-- existing affected-row check will return a conflict instead of auditing
-- success while the members still have access. Sharing edits never target
-- member_id. Returning to exclusive mode restores the previous write path.
CREATE FUNCTION reject_personal_write_to_shared_dsh() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RETURN NULL;
END;
$$;

CREATE TRIGGER cloud_dsh_shared_write_guard
    BEFORE UPDATE OF member_id ON cloud_dsh_grant
    FOR EACH ROW WHEN (OLD.shared_revisions IS NOT NULL)
    EXECUTE FUNCTION reject_personal_write_to_shared_dsh();
