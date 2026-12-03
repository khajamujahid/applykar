-- Feed-only career-site sources: Gem, UKG Pro (UltiPro) Recruiting, Oracle Recruiting Cloud, Teamtailor.
ALTER TYPE job_source ADD VALUE IF NOT EXISTS 'gem';
ALTER TYPE job_source ADD VALUE IF NOT EXISTS 'ultipro';
ALTER TYPE job_source ADD VALUE IF NOT EXISTS 'oracle';
ALTER TYPE job_source ADD VALUE IF NOT EXISTS 'teamtailor';
