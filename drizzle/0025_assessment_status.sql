-- Post-submission email tracking: Applied -> Assessment -> Interview -> Rejected.
ALTER TYPE application_status ADD VALUE IF NOT EXISTS 'assessment' AFTER 'applied';
-- Which inbox message last moved an application (email tracking loop) and its AI classification.
ALTER TABLE inbox_messages ADD COLUMN IF NOT EXISTS ai_kind text;
