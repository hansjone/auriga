-- Desktop permissions are independent of uploader metadata and of cloud catalog visibility.
ALTER TABLE catalog_package
    ADD COLUMN install_scope text NOT NULL DEFAULT 'members' CHECK (install_scope IN ('tenant','members','selected')),
    ADD COLUMN install_groups uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN install_members uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN install_requestable boolean NOT NULL DEFAULT true,
    ADD COLUMN install_revision bigint NOT NULL DEFAULT 1 CHECK (install_revision BETWEEN 1 AND 9007199254740991);

-- Backfill all tenants once, in the same transaction as the RLS restoration.
ALTER TABLE catalog_package DISABLE ROW LEVEL SECURITY;
UPDATE catalog_package
SET install_scope = CASE WHEN visibility = 'groups' THEN 'selected' ELSE visibility END,
    install_groups = group_ids, install_requestable = false;
ALTER TABLE catalog_package ENABLE ROW LEVEL SECURITY;

CREATE TABLE catalog_install_request (
    id uuid PRIMARY KEY, tenant_id uuid NOT NULL, package_id uuid NOT NULL, account_id uuid NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','revoked')),
    reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1024),
    created_at timestamptz NOT NULL, decided_by uuid, decided_at timestamptz,
    decision_reason text CHECK (length(decision_reason) BETWEEN 1 AND 1024),
    expires_at timestamptz, permissions jsonb NOT NULL,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
    FOREIGN KEY (tenant_id,package_id) REFERENCES catalog_package(tenant_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX catalog_install_request_pending
    ON catalog_install_request(tenant_id,package_id,account_id) WHERE status='pending';
CREATE INDEX catalog_install_request_member
    ON catalog_install_request(tenant_id,account_id,package_id,id DESC);
CREATE INDEX catalog_install_request_page ON catalog_install_request(tenant_id,id);
SELECT auriga_enable_tenant_rls('catalog_install_request');
