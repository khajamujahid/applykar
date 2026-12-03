-- Rotation tiers for a large board list: new boards (never synced) and the watch tier (boards with no US jobs, polled by
-- cheap job-count probes) each get a partial index so claiming a batch never sorts the whole companies table.
CREATE INDEX IF NOT EXISTS companies_new_idx ON companies (created_at) WHERE enabled AND open_jobs IS NULL;
CREATE INDEX IF NOT EXISTS companies_watch_idx ON companies (last_synced_at NULLS FIRST) WHERE enabled AND open_jobs IS NOT NULL AND COALESCE(us_jobs, 0) = 0;
