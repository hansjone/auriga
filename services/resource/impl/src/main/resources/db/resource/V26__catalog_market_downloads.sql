ALTER TABLE catalog_market_total ADD COLUMN download_count bigint NOT NULL DEFAULT 0
    CHECK (download_count >= 0);

-- Backfill retained desktop tickets consumed by the artifact download endpoint.
-- Restore tenant policies within the same migration transaction.
ALTER TABLE catalog_ticket DISABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_market_total DISABLE ROW LEVEL SECURITY;
UPDATE catalog_market_total totals
SET download_count = downloads.total
FROM (
    SELECT tenant_id, package_id, count(*) AS total
    FROM catalog_ticket WHERE consumed_at IS NOT NULL
    GROUP BY tenant_id, package_id
) downloads
WHERE totals.tenant_id = downloads.tenant_id AND totals.package_id = downloads.package_id;
ALTER TABLE catalog_market_total ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_ticket ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE VIEW catalog_market_count WITH (security_invoker = true) AS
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
       t.star_count + coalesce(d.stars, 0) AS star_count,
       t.download_count
FROM catalog_market_total t
LEFT JOIN adjustments d USING (tenant_id, package_id);
