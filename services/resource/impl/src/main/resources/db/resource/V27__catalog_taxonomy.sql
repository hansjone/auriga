-- Taxonomy is tenant metadata. It never changes a signed manifest or package revision.
CREATE TABLE catalog_taxonomy (
    tenant_id uuid PRIMARY KEY,
    revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
    vocabulary jsonb NOT NULL CHECK (jsonb_typeof(vocabulary) = 'object')
);
SELECT auriga_enable_tenant_rls('catalog_taxonomy');

ALTER TABLE catalog_package ADD COLUMN category_ids jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(category_ids) = 'array' AND jsonb_array_length(category_ids) <= 2);
-- Until quorum, a reviewer's proposed categories are private to the review.
ALTER TABLE catalog_review ADD COLUMN proposed_categories jsonb
    CHECK (jsonb_typeof(proposed_categories) = 'array' AND jsonb_array_length(proposed_categories) BETWEEN 1 AND 2);
