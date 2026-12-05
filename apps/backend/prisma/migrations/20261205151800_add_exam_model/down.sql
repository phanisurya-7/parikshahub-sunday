-- Reversible rollback script for 20261205151800_add_exam_model
ALTER TABLE "exam_applications" DROP CONSTRAINT IF EXISTS "exam_applications_exam_id_fkey";
DROP INDEX IF EXISTS "exam_applications_candidate_id_exam_id_key";
DROP INDEX IF EXISTS "exam_applications_exam_id_idx";
ALTER TABLE "exam_applications" DROP COLUMN IF EXISTS "exam_id";

DROP INDEX IF EXISTS "exams_application_start_date_application_end_date_idx";
DROP INDEX IF EXISTS "exams_status_idx";
DROP INDEX IF EXISTS "exams_exam_code_key";
DROP TABLE IF EXISTS "exams";
DROP TYPE IF EXISTS "ExamStatus";
