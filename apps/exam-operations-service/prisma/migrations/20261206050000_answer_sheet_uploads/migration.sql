-- CreateEnum
CREATE TYPE "AnswerSheetUploadStatus" AS ENUM (
    'INITIATED',
    'UPLOADING',
    'UPLOADED',
    'PROCESSING',
    'COMPLETED',
    'QUARANTINED',
    'FAILED'
);

-- CreateEnum
CREATE TYPE "ManualReviewDecision" AS ENUM ('PENDING_REVIEW', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "answer_sheet_uploads" (
    "id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "allocation_id" UUID NOT NULL,
    "roll_number" VARCHAR(60) NOT NULL,
    "idempotency_key" VARCHAR(180) NOT NULL,
    "mime_type" VARCHAR(100) NOT NULL,
    "total_chunks" INTEGER NOT NULL,
    "total_size_bytes" INTEGER NOT NULL,
    "expected_sha256" VARCHAR(64) NOT NULL,
    "actual_sha256" VARCHAR(64),
    "object_key" VARCHAR(255),
    "status" "AnswerSheetUploadStatus" NOT NULL DEFAULT 'INITIATED',
    "review_status" "ManualReviewDecision",
    "quarantine_reason" VARCHAR(500),
    "review_decision_note" VARCHAR(500),
    "reviewed_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "answer_sheet_uploads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "answer_sheet_chunks" (
    "id" UUID NOT NULL,
    "upload_id" UUID NOT NULL,
    "chunk_index" INTEGER NOT NULL,
    "chunk_sha256" VARCHAR(64) NOT NULL,
    "byte_length" INTEGER NOT NULL,
    "object_key" VARCHAR(255) NOT NULL,
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "answer_sheet_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "answer_sheet_uploads_idempotency_key_key" ON "answer_sheet_uploads"("idempotency_key");
CREATE INDEX "answer_sheet_uploads_exam_id_application_id_idx" ON "answer_sheet_uploads"("exam_id", "application_id");
CREATE INDEX "answer_sheet_uploads_exam_id_status_idx" ON "answer_sheet_uploads"("exam_id", "status");
CREATE UNIQUE INDEX "answer_sheet_chunks_upload_id_chunk_index_key" ON "answer_sheet_chunks"("upload_id", "chunk_index");

-- Safeguards: at most ONE valid/active answer-sheet upload per (exam, application) and per (exam, checksum)
CREATE UNIQUE INDEX "answer_sheet_uploads_one_valid_per_app_idx"
ON "answer_sheet_uploads" ("exam_id", "application_id")
WHERE ("status" IN ('UPLOADED', 'PROCESSING', 'COMPLETED'));

CREATE UNIQUE INDEX "answer_sheet_uploads_unique_checksum_per_exam_idx"
ON "answer_sheet_uploads" ("exam_id", "actual_sha256")
WHERE ("status" IN ('UPLOADED', 'PROCESSING', 'COMPLETED') AND "actual_sha256" IS NOT NULL);

-- AddForeignKey
ALTER TABLE "answer_sheet_uploads" ADD CONSTRAINT "answer_sheet_uploads_allocation_id_fkey"
FOREIGN KEY ("allocation_id") REFERENCES "centre_allocations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "answer_sheet_chunks" ADD CONSTRAINT "answer_sheet_chunks_upload_id_fkey"
FOREIGN KEY ("upload_id") REFERENCES "answer_sheet_uploads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
