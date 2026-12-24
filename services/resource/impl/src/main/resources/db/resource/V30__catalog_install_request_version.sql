-- Existing pending requests keep their permission ceiling and revalidate the default release.
ALTER TABLE catalog_install_request ADD COLUMN version_id uuid;
