-- Local versions describe the last run only. They never replace a market installation.
ALTER TABLE catalog_desktop_result
 ADD COLUMN enabled boolean,
 DROP CONSTRAINT catalog_desktop_result_status_check,
 ADD CONSTRAINT catalog_desktop_result_status_check CHECK (
   (status IN ('applied','failed','skipped','incompatible','conflict','blocked','opted_out','unknown')
    AND enabled IS NULL)
   OR (status IN ('local_development','local_newer') AND enabled IS NOT NULL
       AND version IS NOT NULL AND length(version) BETWEEN 1 AND 128)
 );
