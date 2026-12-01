-- One row per queue drain: where it ran, how long Chromium took to start, and how long the run took.
CREATE TABLE IF NOT EXISTS apply_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  runtime text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  launch_ms integer,
  duration_ms integer,
  processed integer NOT NULL DEFAULT 0,
  requeued integer NOT NULL DEFAULT 0,
  error text
);
