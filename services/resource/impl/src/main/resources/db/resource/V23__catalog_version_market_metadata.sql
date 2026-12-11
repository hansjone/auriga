-- Catalog copy belongs to the version. Keep the signed manifest's wire format unchanged.
ALTER TABLE catalog_version ADD COLUMN market_metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
