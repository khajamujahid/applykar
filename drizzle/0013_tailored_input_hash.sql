-- The tailored PDF is reused (same bytes uploaded and downloaded) while the resume and JD are unchanged.
ALTER TABLE tailored_resumes ADD COLUMN IF NOT EXISTS input_hash text;
