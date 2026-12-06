ALTER TABLE "confirmed_application_refs"
  ADD COLUMN IF NOT EXISTS "candidate_email" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "candidate_phone" VARCHAR(30);
