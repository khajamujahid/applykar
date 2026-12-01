-- L-4: extension pairing tokens expire (90 days) and record last use.
ALTER TABLE extension_tokens ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE extension_tokens ADD COLUMN IF NOT EXISTS last_used_at timestamptz;
