-- Keep the existing execution status vocabulary readable on rollback.
-- Local details are valid only while their runId matches the current row.
ALTER TABLE catalog_desktop_result ADD COLUMN local_result jsonb;
