-- auriga:destructive
-- Fresh installations use only client grants. Older schemas are not imported.
-- Retain revoked grants so a stale revision cannot become current again.
CREATE TABLE cloud_dsh_grant (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    instance_id uuid NOT NULL,
    deployment_id text NOT NULL CHECK (deployment_id ~ '^[0-9a-f]{64}$'),
    member_id uuid,
    -- NULL selects personal access. An empty map selects sharing without grants.
    -- Each member keeps its own revision when a peer is added or removed.
    shared_revisions jsonb,
    CONSTRAINT cloud_dsh_single_mode CHECK (
        shared_revisions IS NULL OR
        (member_id IS NULL AND jsonb_typeof(shared_revisions) = 'object')
    ),
    revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
    UNIQUE (tenant_id, instance_id, deployment_id)
);

CREATE INDEX cloud_dsh_grant_member_idx ON cloud_dsh_grant (tenant_id, member_id)
    WHERE member_id IS NOT NULL;
SELECT auriga_enable_tenant_rls('cloud_dsh_grant');

-- A personal write cannot revoke a shared grant. Require the shared access
-- path even when a caller attempts to assign NULL to an already NULL member.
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
