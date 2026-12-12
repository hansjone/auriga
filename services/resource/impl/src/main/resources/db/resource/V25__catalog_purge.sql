-- Independent of the deleted catalog rows. Every worker rechecks references under the object lock.
CREATE TABLE catalog_purge_file (
    tenant_id uuid NOT NULL,
    package_id uuid NOT NULL,
    digest text NOT NULL,
    due timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, package_id, digest)
);
SELECT auriga_enable_tenant_rls('catalog_purge_file');
CREATE INDEX catalog_purge_due ON catalog_purge_file (tenant_id, due, package_id, digest);
