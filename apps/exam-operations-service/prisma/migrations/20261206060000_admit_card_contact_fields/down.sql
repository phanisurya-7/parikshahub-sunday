ALTER TABLE "confirmed_application_refs"
  DROP COLUMN IF EXISTS "candidate_phone",
  DROP COLUMN IF EXISTS "candidate_email";
