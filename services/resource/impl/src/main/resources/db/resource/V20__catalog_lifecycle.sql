-- Additive catalog lifecycle migration: package archiving and cancelled review submissions.
ALTER TABLE catalog_package
  ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

ALTER TABLE catalog_review
  DROP CONSTRAINT IF EXISTS catalog_review_status_check;

ALTER TABLE catalog_review
  ADD CONSTRAINT catalog_review_status_check
  CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled'));
