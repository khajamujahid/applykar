CREATE TABLE IF NOT EXISTS worker_heartbeats (
  id text PRIMARY KEY,
  kind text NOT NULL,
  host text,
  last_seen timestamptz NOT NULL DEFAULT now(),
  claims uuid[] NOT NULL DEFAULT '{}',
  info jsonb
);
