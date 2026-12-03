ALTER TABLE catalog_package
    ADD COLUMN installation_count integer NOT NULL DEFAULT 0 CHECK (installation_count >= 0),
    ADD COLUMN star_count integer NOT NULL DEFAULT 0 CHECK (star_count >= 0);

-- One entry for an active desktop client, even if several owners reported that client.
CREATE TABLE catalog_market_desktop_client (
    tenant_id uuid NOT NULL,
    package_id uuid NOT NULL,
    client_id uuid NOT NULL,
    active_reports integer NOT NULL CHECK (active_reports >= 0),
    PRIMARY KEY (tenant_id, package_id, client_id),
    FOREIGN KEY (tenant_id, package_id) REFERENCES catalog_package(tenant_id, id)
);

-- Flyway runs this once, in one transaction, as the schema owner without BYPASSRLS.
-- Follow the existing backfill pattern: hold the DDL locks until RLS is restored.
ALTER TABLE catalog_package DISABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_installation DISABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_instance_installation DISABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_plugin_star DISABLE ROW LEVEL SECURITY;

DELETE FROM catalog_market_desktop_client;
INSERT INTO catalog_market_desktop_client (tenant_id, package_id, client_id, active_reports)
SELECT tenant_id, package_id, client_id, count(*)
FROM catalog_installation
WHERE COALESCE(market_installed, document->'report'->>'state' IN ('applied','disabled'))
GROUP BY tenant_id, package_id, client_id;

WITH contributions AS (
    SELECT tenant_id, package_id, count(*) AS installs, 0 AS stars
    FROM catalog_market_desktop_client GROUP BY tenant_id, package_id
    UNION ALL
    SELECT tenant_id, package_id, count(*), 0
    FROM catalog_instance_installation WHERE market_installed GROUP BY tenant_id, package_id
    UNION ALL
    SELECT tenant_id, package_id, 0, count(*)
    FROM catalog_plugin_star GROUP BY tenant_id, package_id
), totals AS (
    SELECT tenant_id, package_id, sum(installs) AS installs, sum(stars) AS stars
    FROM contributions GROUP BY tenant_id, package_id
), backfill AS (
    SELECT p.tenant_id, p.id, coalesce(t.installs, 0) AS installs, coalesce(t.stars, 0) AS stars
    FROM catalog_package p LEFT JOIN totals t ON t.tenant_id = p.tenant_id AND t.package_id = p.id
)
UPDATE catalog_package p SET installation_count = b.installs, star_count = b.stars
FROM backfill b
WHERE b.tenant_id = p.tenant_id AND b.id = p.id
  AND (p.installation_count, p.star_count) IS DISTINCT FROM (b.installs, b.stars);

SELECT auriga_enable_tenant_rls('catalog_market_desktop_client');
ALTER TABLE catalog_plugin_star ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_instance_installation ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_installation ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_package ENABLE ROW LEVEL SECURITY;

CREATE INDEX catalog_market_by_id ON catalog_package (tenant_id, archived, id DESC);
CREATE INDEX catalog_market_by_kind ON catalog_package (tenant_id, archived, kind, id DESC);
CREATE INDEX catalog_market_by_installs ON catalog_package
    (tenant_id, archived, installation_count DESC, id DESC);
CREATE INDEX catalog_market_by_stars ON catalog_package
    (tenant_id, archived, star_count DESC, id DESC);
CREATE INDEX catalog_market_released ON catalog_version (tenant_id, package_id)
    WHERE state IN ('published','deprecated') OR (state = 'withdrawn' AND release_sequence IS NOT NULL);

CREATE FUNCTION catalog_market_installation_delta(tid uuid, pkg uuid, client uuid, delta integer)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    reports integer;
BEGIN
    IF client IS NOT NULL THEN
        -- Atomic upsert/decrement serializes first and last reports for a desktop client.
        IF delta > 0 THEN
            INSERT INTO resource.catalog_market_desktop_client AS d
                (tenant_id, package_id, client_id, active_reports)
            VALUES (tid, pkg, client, 1)
            ON CONFLICT (tenant_id, package_id, client_id)
                DO UPDATE SET active_reports = d.active_reports + 1
            RETURNING active_reports INTO reports;
            IF reports <> 1 THEN RETURN; END IF;
        ELSE
            UPDATE resource.catalog_market_desktop_client
            SET active_reports = active_reports - 1
            WHERE tenant_id = tid AND package_id = pkg AND client_id = client
            RETURNING active_reports INTO STRICT reports;
            IF reports <> 0 THEN RETURN; END IF;
            DELETE FROM resource.catalog_market_desktop_client
            WHERE tenant_id = tid AND package_id = pkg AND client_id = client;
        END IF;
    END IF;
    UPDATE resource.catalog_package SET installation_count = installation_count + delta
    WHERE tenant_id = tid AND id = pkg;
END;
$$;

CREATE FUNCTION catalog_market_installation_changed()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    was_installed boolean := false;
    is_installed boolean := false;
    old_client uuid;
    new_client uuid;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        was_installed := OLD.market_installed IS TRUE;
        IF TG_ARGV[0] = 'desktop' THEN
            old_client := OLD.client_id;
            was_installed := COALESCE(OLD.market_installed, OLD.document->'report'->>'state'
                                      IN ('applied','disabled')) IS TRUE;
        END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        is_installed := NEW.market_installed IS TRUE;
        IF TG_ARGV[0] = 'desktop' THEN
            new_client := NEW.client_id;
            is_installed := COALESCE(NEW.market_installed, NEW.document->'report'->>'state'
                                     IN ('applied','disabled')) IS TRUE;
        END IF;
    END IF;
    IF was_installed AND is_installed AND (OLD.tenant_id, OLD.package_id, old_client)
        IS NOT DISTINCT FROM (NEW.tenant_id, NEW.package_id, new_client) THEN
        RETURN NULL;
    END IF;
    IF was_installed THEN
        PERFORM resource.catalog_market_installation_delta(OLD.tenant_id, OLD.package_id, old_client, -1);
    END IF;
    IF is_installed THEN
        PERFORM resource.catalog_market_installation_delta(NEW.tenant_id, NEW.package_id, new_client, 1);
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER catalog_market_desktop_changed
    AFTER INSERT OR UPDATE OF market_installed, document, tenant_id, package_id, client_id OR DELETE
    ON catalog_installation FOR EACH ROW EXECUTE FUNCTION catalog_market_installation_changed('desktop');
CREATE TRIGGER catalog_market_cloud_changed
    AFTER INSERT OR UPDATE OF market_installed, tenant_id, package_id OR DELETE
    ON catalog_instance_installation FOR EACH ROW EXECUTE FUNCTION catalog_market_installation_changed('cloud');

CREATE FUNCTION catalog_market_star_changed()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND (OLD.tenant_id, OLD.package_id) = (NEW.tenant_id, NEW.package_id) THEN
        RETURN NULL;
    END IF;
    IF TG_OP <> 'INSERT' THEN
        UPDATE resource.catalog_package SET star_count = star_count - 1
        WHERE tenant_id = OLD.tenant_id AND id = OLD.package_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        UPDATE resource.catalog_package SET star_count = star_count + 1
        WHERE tenant_id = NEW.tenant_id AND id = NEW.package_id;
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER catalog_market_star_changed
    AFTER INSERT OR UPDATE OF tenant_id, package_id OR DELETE ON catalog_plugin_star
    FOR EACH ROW EXECUTE FUNCTION catalog_market_star_changed();

-- Preserve literal substring matching for every field independently. Normalizing published
-- metadata at write time avoids repeated JSON extraction and lowercasing on each search.
CREATE FUNCTION catalog_market_search_fields(manifest jsonb, author_name text, department text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT ARRAY(
        SELECT lower(field)
        FROM unnest(ARRAY[
            manifest#>>'{description,en}', manifest#>>'{description,zh-CN}',
            manifest#>>'{displayName,en}', manifest#>>'{displayName,zh-CN}',
            manifest->>'description', author_name, department
        ]) AS field
        WHERE field IS NOT NULL
        UNION ALL
        SELECT lower(tag)
        FROM jsonb_array_elements_text(
            CASE WHEN jsonb_typeof(manifest#>'{plugin,tags}') = 'array'
                 THEN manifest#>'{plugin,tags}' ELSE '[]'::jsonb END
        ) AS tag
        UNION ALL
        SELECT lower(tag)
        FROM jsonb_array_elements_text(
            CASE WHEN jsonb_typeof(manifest#>'{skill,tags}') = 'array'
                 THEN manifest#>'{skill,tags}' ELSE '[]'::jsonb END
        ) AS tag
    );
$$;

ALTER TABLE catalog_version ADD COLUMN market_search_fields text[]
    GENERATED ALWAYS AS (CASE WHEN state = 'published' THEN resource.catalog_market_search_fields(
        manifest, market_author_name, market_author_department) END) STORED;
