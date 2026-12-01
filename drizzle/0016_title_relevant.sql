-- Precomputed title relevance so Recommended /feed can walk an index instead of a regex seq scan.
-- Boolean is catalog-defaulted (no table rewrite). Backfill only sets true rows. Partial index is small.
-- Idempotent: later migrate runs skip the title regex UPDATE once the index exists.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS title_relevant boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'jobs_relevant_posted_idx'
  ) THEN
    UPDATE jobs
    SET title_relevant = true
    WHERE title_relevant = false
      AND title !~* '\y(intern|internship|co-?op)\y'
      AND (title !~* '\y(cnc|machinist|machine shop|shop technician|hvac|cdl|truck driver|registered nurse|\yrn\y|cna|sales associate|account executive|cashier|warehouse associate|barber|cook|server)\y'
           OR title ~* '\y(software|data|python|backend|machine[- ]learning)\y')
      AND title ~* '\y(software|developer|engineer|engineering|fullstack|full[- ]stack|front[- ]end|frontend|backend|back[- ]end|python|data(?:[- ](?:engineer|analyst|scientist|warehouse|platform|analytics|architect))?|analyst|scientist|machine[- ]learning|\yml\y|artificial intelligence|\yai\y|cloud|devops|sre|platform|infrastructure|site reliability|etl|spark|kafka|sql|postgres|aws|gcp|azure|kubernetes|dbt|snowflake|databricks|golang|typescript|node\.?js)\y';

    CREATE INDEX jobs_relevant_posted_idx
      ON jobs (posted_at DESC)
      WHERE stale_at IS NULL AND duplicate_of IS NULL AND title_relevant;
  END IF;
END $$;
