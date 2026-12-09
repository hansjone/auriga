-- auriga:destructive Relaxes resource_version.size_bytes CHECK from 64 MiB to 512 MiB to match ObjectStore/OpenAPI; existing rows remain valid under the wider bound.
ALTER TABLE resource_version
  DROP CONSTRAINT IF EXISTS resource_version_size_bytes_check;
ALTER TABLE resource_version
  ADD CONSTRAINT resource_version_size_bytes_check
  CHECK (size_bytes BETWEEN 1 AND 536870912);
