DROP TABLE IF EXISTS "result_publication_audit_logs";
DROP TABLE IF EXISTS "published_result_read_models";
DROP TABLE IF EXISTS "merit_list_entries";
DROP INDEX IF EXISTS "result_publications_one_active_per_exam_idx";
DROP TABLE IF EXISTS "result_publications";
DROP TABLE IF EXISTS "result_publication_configs";
ALTER TABLE "confirmed_application_refs"
  DROP COLUMN IF EXISTS "candidate_phone",
  DROP COLUMN IF EXISTS "candidate_email";
