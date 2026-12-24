-- Native state is independent from a desired-state refresh and from the startup result.
ALTER TABLE catalog_installation ADD COLUMN desktop_observation jsonb;
ALTER TABLE catalog_installation DISABLE ROW LEVEL SECURITY;
UPDATE catalog_installation SET desktop_observation=document->'report'
 WHERE desktop_reported_at IS NOT NULL;
ALTER TABLE catalog_installation ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_installation FORCE ROW LEVEL SECURITY;

CREATE TABLE catalog_desktop_result (
 tenant_id uuid NOT NULL, owner_id uuid NOT NULL, client_id uuid NOT NULL,
 package_id uuid NOT NULL, run_id uuid NOT NULL,
 status text NOT NULL CHECK(status IN ('applied','failed','skipped','incompatible','conflict','blocked','opted_out','unknown')),
 version text, reported_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,owner_id,client_id,package_id),
 FOREIGN KEY(tenant_id,owner_id,client_id) REFERENCES catalog_desktop_device ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,package_id) REFERENCES catalog_package(tenant_id,id) ON DELETE CASCADE
);
SELECT auriga_enable_tenant_rls('catalog_desktop_result');
