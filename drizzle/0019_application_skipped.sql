-- Background auto-apply skips a job it can't finish on its own (captcha, needs-you question) and moves on.
ALTER TYPE application_status ADD VALUE IF NOT EXISTS 'skipped';
