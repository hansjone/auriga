-- Independent host deployments have no placement, pool or node lifecycle.
-- Keep the row after revocation so an old revision can never become current again.
CREATE TABLE cloud_dsh_grant (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    instance_id uuid NOT NULL,
    deployment_id text NOT NULL CHECK (deployment_id ~ '^[0-9a-f]{64}$'),
    member_id uuid,
    revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
    UNIQUE (tenant_id, instance_id, deployment_id)
);

CREATE INDEX cloud_dsh_grant_member_idx ON cloud_dsh_grant (tenant_id, member_id)
    WHERE member_id IS NOT NULL;
SELECT auriga_enable_tenant_rls('cloud_dsh_grant');
