-- Slim 30-day history for the "Recent jobs" page and Excel export.
-- The full jobs table keeps 7 days (Neon free plan = 1 GB); rows leaving it are copied here with only the five
-- fields the page needs (~0.3 KB/row instead of ~1.2 KB), so 10- and 30-day windows fit on the free plan.
CREATE TABLE IF NOT EXISTS job_archive (
  id uuid PRIMARY KEY,
  company text NOT NULL,
  title text NOT NULL,
  url text NOT NULL,
  posted_at timestamptz NOT NULL,
  us boolean NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS job_archive_posted_idx ON job_archive (posted_at DESC, id DESC);
