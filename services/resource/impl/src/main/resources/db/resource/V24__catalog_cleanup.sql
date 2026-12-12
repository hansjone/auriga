-- auriga:destructive New CHECK constraints enforce valid cleanup states. Pre-existing rows keep null cleanup fields.
-- Keep the release sequence, original manifest, signatures and review history.
-- A pending/failed version owns its remaining artifacts until the worker finishes.
ALTER TABLE catalog_version
    ADD COLUMN cleanup_state text CHECK (cleanup_state IN ('pending','failed','cleaned')),
    ADD COLUMN cleanup_due timestamptz,
    ADD COLUMN cleanup_actor uuid,
    ADD COLUMN cleanup_requested_at timestamptz,
    ADD CONSTRAINT catalog_cleanup_withdrawn CHECK (
        cleanup_state IS NULL OR (state='withdrawn' AND release_sequence IS NOT NULL
            AND cleanup_actor IS NOT NULL AND cleanup_requested_at IS NOT NULL));

CREATE INDEX catalog_cleanup_due ON catalog_version (tenant_id,cleanup_due,id)
    WHERE cleanup_due IS NOT NULL;
CREATE INDEX catalog_cleanup_artifacts ON catalog_artifact (tenant_id,package_id,version_id);
