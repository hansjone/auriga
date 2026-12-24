-- Desktop startup assignments are explicitly opted in. Legacy exact-version rules are not imported.
CREATE TABLE catalog_desktop_assignment (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, package_id uuid NOT NULL,
 scope text NOT NULL CHECK(scope IN ('tenant','member','group')), target_id uuid NOT NULL,
 installation_mode text NOT NULL CHECK(installation_mode IN ('required','default','optional')),
 version_policy text NOT NULL CHECK(version_policy IN ('latest_compatible','fixed')),
 version_id uuid, active boolean NOT NULL DEFAULT true, revision bigint NOT NULL DEFAULT 1,
 CHECK ((version_policy='fixed')=(version_id IS NOT NULL)),
 FOREIGN KEY(tenant_id,package_id) REFERENCES catalog_package(tenant_id,id),
 FOREIGN KEY(tenant_id,package_id,version_id) REFERENCES catalog_version(tenant_id,package_id,id)
);
SELECT auriga_enable_tenant_rls('catalog_desktop_assignment');
CREATE UNIQUE INDEX catalog_desktop_active_rule ON catalog_desktop_assignment(tenant_id,scope,target_id,package_id) WHERE active;
CREATE INDEX catalog_desktop_package ON catalog_desktop_assignment(tenant_id,package_id);

-- Capability reports are observations, never authorization. Keep only the most recent per device.
CREATE TABLE catalog_desktop_device (
 tenant_id uuid NOT NULL, owner_id uuid NOT NULL, client_id uuid NOT NULL,
 environment jsonb NOT NULL, last_seen_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,owner_id,client_id)
);
SELECT auriga_enable_tenant_rls('catalog_desktop_device');
CREATE TABLE catalog_desktop_resolution (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, owner_id uuid NOT NULL, client_id uuid NOT NULL,
 package_id uuid NOT NULL, manual boolean NOT NULL, snapshot jsonb NOT NULL, expires_at timestamptz NOT NULL,
 UNIQUE(tenant_id,owner_id,client_id,package_id,manual),
 FOREIGN KEY(tenant_id,package_id) REFERENCES catalog_package(tenant_id,id) ON DELETE CASCADE
);
SELECT auriga_enable_tenant_rls('catalog_desktop_resolution');
ALTER TABLE catalog_installation ADD COLUMN desktop_snapshot jsonb;
ALTER TABLE catalog_installation ADD COLUMN desktop_reported_at timestamptz;
