CREATE TABLE catalog_market_total (
    tenant_id uuid NOT NULL,
    package_id uuid NOT NULL,
    installation_count integer NOT NULL DEFAULT 0 CHECK (installation_count >= 0),
    star_count integer NOT NULL DEFAULT 0 CHECK (star_count >= 0),
    PRIMARY KEY (tenant_id, package_id),
    FOREIGN KEY (tenant_id, package_id) REFERENCES catalog_package(tenant_id, id) ON DELETE CASCADE
);

-- One entry for an active desktop client, even if several owners reported that client.
CREATE TABLE catalog_market_desktop_client (
    tenant_id uuid NOT NULL,
    package_id uuid NOT NULL,
    client_id uuid NOT NULL,
    active_reports integer NOT NULL CHECK (active_reports >= 0),
    PRIMARY KEY (tenant_id, package_id, client_id),
    FOREIGN KEY (tenant_id, package_id) REFERENCES catalog_market_total(tenant_id, package_id)
        ON DELETE CASCADE
);

CREATE TABLE catalog_market_delta (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id uuid NOT NULL,
    package_id uuid NOT NULL,
    client_id uuid,
    installation_delta integer NOT NULL,
    star_delta integer NOT NULL,
    report_delta integer NOT NULL,
    CHECK ((client_id IS NULL AND report_delta = 0) OR
           (client_id IS NOT NULL AND installation_delta = 0 AND star_delta = 0
               AND report_delta IN (-1, 1))),
    FOREIGN KEY (tenant_id, package_id) REFERENCES catalog_market_total(tenant_id, package_id)
        ON DELETE CASCADE
);
CREATE INDEX catalog_market_delta_by_package ON catalog_market_delta (tenant_id, package_id);

-- Flyway runs this once, in one transaction, as the schema owner without BYPASSRLS.
-- Follow the existing backfill pattern: hold the DDL locks until RLS is restored.
ALTER TABLE catalog_package DISABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_installation DISABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_instance_installation DISABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_plugin_star DISABLE ROW LEVEL SECURITY;

DELETE FROM catalog_market_delta;
WITH contributions AS (
    SELECT tenant_id, package_id, count(DISTINCT client_id) AS installs, 0 AS stars
    FROM catalog_installation
    WHERE COALESCE(market_installed, document->'report'->>'state' IN ('applied','disabled'))
    GROUP BY tenant_id, package_id
    UNION ALL
    SELECT tenant_id, package_id, count(*), 0
    FROM catalog_instance_installation WHERE market_installed GROUP BY tenant_id, package_id
    UNION ALL
    SELECT tenant_id, package_id, 0, count(*)
    FROM catalog_plugin_star GROUP BY tenant_id, package_id
), totals AS (
    SELECT tenant_id, package_id, sum(installs) AS installs, sum(stars) AS stars
    FROM contributions GROUP BY tenant_id, package_id
)
INSERT INTO catalog_market_total (tenant_id, package_id, installation_count, star_count)
SELECT p.tenant_id, p.id, coalesce(t.installs, 0), coalesce(t.stars, 0)
FROM catalog_package p LEFT JOIN totals t ON t.tenant_id = p.tenant_id AND t.package_id = p.id
ON CONFLICT (tenant_id, package_id) DO UPDATE
SET installation_count = EXCLUDED.installation_count, star_count = EXCLUDED.star_count;

DELETE FROM catalog_market_desktop_client;
INSERT INTO catalog_market_desktop_client (tenant_id, package_id, client_id, active_reports)
SELECT tenant_id, package_id, client_id, count(*)
FROM catalog_installation
WHERE COALESCE(market_installed, document->'report'->>'state' IN ('applied','disabled'))
GROUP BY tenant_id, package_id, client_id;

SELECT auriga_enable_tenant_rls('catalog_market_total');
SELECT auriga_enable_tenant_rls('catalog_market_delta');
SELECT auriga_enable_tenant_rls('catalog_market_desktop_client');
ALTER TABLE catalog_plugin_star ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_instance_installation ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_installation ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_package ENABLE ROW LEVEL SECURITY;

CREATE VIEW catalog_market_count WITH (security_invoker = true) AS
WITH pending AS (
    SELECT tenant_id, package_id, client_id, sum(installation_delta) AS installs,
           sum(star_delta) AS stars, sum(report_delta) AS reports
    FROM catalog_market_delta GROUP BY tenant_id, package_id, client_id
), adjustments AS (
    SELECT p.tenant_id, p.package_id,
           sum(p.installs + ((coalesce(c.active_reports, 0) + p.reports) > 0)::integer
                          - (coalesce(c.active_reports, 0) > 0)::integer)::bigint AS installs,
           sum(p.stars)::bigint AS stars
    FROM pending p LEFT JOIN catalog_market_desktop_client c USING (tenant_id, package_id, client_id)
    GROUP BY p.tenant_id, p.package_id
)
SELECT t.tenant_id, t.package_id,
       t.installation_count + coalesce(d.installs, 0) AS installation_count,
       t.star_count + coalesce(d.stars, 0) AS star_count
FROM catalog_market_total t
LEFT JOIN adjustments d USING (tenant_id, package_id);

CREATE FUNCTION catalog_market_package_created()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    INSERT INTO resource.catalog_market_total (tenant_id, package_id)
    VALUES (NEW.tenant_id, NEW.id);
    RETURN NULL;
END;
$$;

CREATE TRIGGER catalog_market_package_created
    AFTER INSERT ON catalog_package FOR EACH ROW EXECUTE FUNCTION catalog_market_package_created();

CREATE FUNCTION catalog_market_record_delta(tid uuid, pkg uuid, installs integer, stars integer,
    client uuid DEFAULT NULL, reports integer DEFAULT 0)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    INSERT INTO resource.catalog_market_delta
        (tenant_id, package_id, client_id, installation_delta, star_delta, report_delta)
    VALUES (tid, pkg, client, installs, stars, reports);

    -- This is the sole rollup lock for both totals and desktop client rows. Appending a
    -- delta only takes a compatible foreign-key KEY SHARE lock, even for a shared client.
    PERFORM 1 FROM resource.catalog_market_total
    WHERE tenant_id = tid AND package_id = pkg FOR NO KEY UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;

    -- Delete only visible deltas. Changes committed by competing writers are either
    -- folded here or left for the exact read view and the next rollup.
    WITH applied AS (
        DELETE FROM resource.catalog_market_delta
        WHERE tenant_id = tid AND package_id = pkg
        RETURNING client_id, installation_delta, star_delta, report_delta
    ), client_changes AS (
        SELECT a.client_id, coalesce(c.active_reports, 0) AS before_reports,
               coalesce(c.active_reports, 0) + sum(a.report_delta) AS after_reports
        FROM applied a
        LEFT JOIN resource.catalog_market_desktop_client c
            ON c.tenant_id = tid AND c.package_id = pkg AND c.client_id = a.client_id
        WHERE a.client_id IS NOT NULL
        GROUP BY a.client_id, c.active_reports
    ), saved_clients AS (
        INSERT INTO resource.catalog_market_desktop_client
            (tenant_id, package_id, client_id, active_reports)
        SELECT tid, pkg, client_id, after_reports FROM client_changes WHERE after_reports <> 0
        ON CONFLICT (tenant_id, package_id, client_id)
            DO UPDATE SET active_reports = EXCLUDED.active_reports
    ), removed_clients AS (
        DELETE FROM resource.catalog_market_desktop_client c
        USING client_changes a
        WHERE c.tenant_id = tid AND c.package_id = pkg AND c.client_id = a.client_id
          AND a.after_reports = 0
    ), sum_applied AS (
        SELECT coalesce(sum(installation_delta), 0) + (
            SELECT coalesce(sum((after_reports > 0)::integer - (before_reports > 0)::integer), 0)
            FROM client_changes
        ) AS installs, coalesce(sum(star_delta), 0) AS stars
        FROM applied
    )
    UPDATE resource.catalog_market_total t
    SET installation_count = t.installation_count + s.installs,
        star_count = t.star_count + s.stars
    FROM sum_applied s
    WHERE t.tenant_id = tid AND t.package_id = pkg;
END;
$$;

CREATE INDEX catalog_market_by_id ON catalog_package (tenant_id, archived, id DESC);
CREATE INDEX catalog_market_by_kind ON catalog_package (tenant_id, archived, kind, id DESC);
CREATE INDEX catalog_market_released ON catalog_version (tenant_id, package_id)
    WHERE state IN ('published','deprecated') OR (state = 'withdrawn' AND release_sequence IS NOT NULL);

CREATE FUNCTION catalog_market_installation_delta(tid uuid, pkg uuid, client uuid, delta integer)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF client IS NULL THEN
        PERFORM resource.catalog_market_record_delta(tid, pkg, delta, 0);
    ELSE
        PERFORM resource.catalog_market_record_delta(tid, pkg, 0, 0, client, delta);
    END IF;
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
        PERFORM resource.catalog_market_record_delta(OLD.tenant_id, OLD.package_id, 0, -1);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM resource.catalog_market_record_delta(NEW.tenant_id, NEW.package_id, 0, 1);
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
