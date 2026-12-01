-- Additive catalog lifecycle migration: package archiving and cancelled review submissions.
ALTER TABLE catalog_package
  ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

-- Relax status check so cancelled review submissions remain N-1 compatible without tightening constraints.
ALTER TABLE catalog_review
  DROP CONSTRAINT IF EXISTS catalog_review_status_check;
