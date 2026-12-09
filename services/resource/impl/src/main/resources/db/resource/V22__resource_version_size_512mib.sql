-- Align classic resource_version size_bytes with ObjectStore / OpenAPI 512 MiB plugin archive limit.
ALTER TABLE resource_version
  DROP CONSTRAINT IF EXISTS resource_version_size_bytes_check;
ALTER TABLE resource_version
  ADD CONSTRAINT resource_version_size_bytes_check
  CHECK (size_bytes BETWEEN 1 AND 536870912);
