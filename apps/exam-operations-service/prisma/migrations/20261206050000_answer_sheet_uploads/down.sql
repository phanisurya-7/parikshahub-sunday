DROP INDEX IF EXISTS "answer_sheet_uploads_unique_checksum_per_exam_idx";
DROP INDEX IF EXISTS "answer_sheet_uploads_one_valid_per_app_idx";
DROP TABLE IF EXISTS "answer_sheet_chunks";
DROP TABLE IF EXISTS "answer_sheet_uploads";
DROP TYPE IF EXISTS "ManualReviewDecision";
DROP TYPE IF EXISTS "AnswerSheetUploadStatus";
