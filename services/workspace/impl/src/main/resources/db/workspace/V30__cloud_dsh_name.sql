-- Metadata has its own lifetime and optimistic lock, even before the first grant.
CREATE TABLE cloud_dsh_name (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    instance_id uuid NOT NULL,
    deployment_id text NOT NULL CHECK (deployment_id ~ '^[0-9a-f]{64}$'),
    display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 64),
    name_revision bigint NOT NULL CHECK (name_revision BETWEEN 1 AND 9007199254740991),
    UNIQUE (tenant_id, instance_id, deployment_id)
);
SELECT auriga_enable_tenant_rls('cloud_dsh_name');
