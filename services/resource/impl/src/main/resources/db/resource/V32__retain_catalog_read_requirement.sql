-- V28 cannot reliably distinguish previously edited upgrades from newly created rows.
-- Preserve the read requirement for all existing organization-wide grants. An explicit
-- personal grant or individual approval remains independent of that requirement.
ALTER TABLE catalog_package ADD COLUMN install_requires_read boolean NOT NULL DEFAULT true;
ALTER TABLE catalog_package ALTER COLUMN install_requires_read SET DEFAULT false;
