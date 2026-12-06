-- Phase I: Result Publication, Merit List, Corrections & Rebuildable Read Model

ALTER TABLE "confirmed_application_refs"
  ADD COLUMN IF NOT EXISTS "candidate_email" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "candidate_phone" VARCHAR(30);

CREATE TABLE "result_publication_configs" (
  "id" UUID NOT NULL,
  "exam_id" UUID NOT NULL,
  "expected_scoring_version" VARCHAR(40) NOT NULL DEFAULT 'v1',
  "expected_normalization_version" VARCHAR(40) NOT NULL DEFAULT 'v1',
  "normalization_enabled" BOOLEAN NOT NULL DEFAULT false,
  "release_at" TIMESTAMP(3) NOT NULL,
  "tie_breaker_rule" VARCHAR(160) NOT NULL DEFAULT 'NORM_DESC_RAW_DESC_CORRECT_DESC_INCORRECT_ASC_APPNUM_ASC',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "result_publication_configs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "result_publication_configs_exam_id_key" ON "result_publication_configs"("exam_id");

CREATE TABLE "result_publications" (
  "id" UUID NOT NULL,
  "exam_id" UUID NOT NULL,
  "publication_version" INTEGER NOT NULL,
  "answer_key_version_id" UUID NOT NULL,
  "answer_key_version" INTEGER NOT NULL,
  "scoring_algorithm_version" VARCHAR(40) NOT NULL,
  "normalization_version" VARCHAR(40) NOT NULL,
  "normalised" BOOLEAN NOT NULL DEFAULT false,
  "tie_breaker_rule" VARCHAR(160) NOT NULL,
  "total_candidates" INTEGER NOT NULL,
  "release_at" TIMESTAMP(3) NOT NULL,
  "published_at" TIMESTAMP(3) NOT NULL,
  "published_by" VARCHAR(120) NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "is_correction" BOOLEAN NOT NULL DEFAULT false,
  "previous_publication_id" UUID,
  "correction_reason" VARCHAR(1000),
  "idempotency_key" VARCHAR(180) NOT NULL,
  "snapshot_checksum" VARCHAR(64) NOT NULL,
  "snapshot_payload" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "result_publications_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "result_publications_idempotency_key_key" ON "result_publications"("idempotency_key");
CREATE UNIQUE INDEX "result_publications_exam_id_publication_version_key" ON "result_publications"("exam_id", "publication_version");
CREATE UNIQUE INDEX "result_publications_one_active_per_exam_idx"
  ON "result_publications"("exam_id")
  WHERE "is_active" = true;
CREATE INDEX "result_publications_exam_id_is_active_idx" ON "result_publications"("exam_id", "is_active");

CREATE TABLE "merit_list_entries" (
  "id" UUID NOT NULL,
  "publication_id" UUID NOT NULL,
  "exam_id" UUID NOT NULL,
  "publication_version" INTEGER NOT NULL,
  "application_id" UUID NOT NULL,
  "application_number" VARCHAR(50) NOT NULL,
  "candidate_id" UUID NOT NULL,
  "candidate_name" VARCHAR(150) NOT NULL,
  "roll_number" VARCHAR(60) NOT NULL,
  "answer_sheet_ref_id" UUID NOT NULL,
  "answer_sheet_s3_key" VARCHAR(255) NOT NULL,
  "answer_sheet_checksum" VARCHAR(64) NOT NULL,
  "answer_key_version_id" UUID NOT NULL,
  "answer_key_version" INTEGER NOT NULL,
  "candidate_score_id" UUID NOT NULL,
  "scoring_algorithm_version" VARCHAR(40) NOT NULL,
  "normalization_version" VARCHAR(40) NOT NULL,
  "raw_score" DOUBLE PRECISION NOT NULL,
  "max_score" DOUBLE PRECISION NOT NULL,
  "normalized_score" DOUBLE PRECISION NOT NULL,
  "correct_count" INTEGER NOT NULL,
  "incorrect_count" INTEGER NOT NULL,
  "unattempted_count" INTEGER NOT NULL,
  "dropped_count" INTEGER NOT NULL,
  "rank" INTEGER NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "merit_list_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "merit_list_entries_publication_id_fkey" FOREIGN KEY ("publication_id") REFERENCES "result_publications"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "merit_list_entries_publication_id_application_id_key" ON "merit_list_entries"("publication_id", "application_id");
CREATE UNIQUE INDEX "merit_list_entries_publication_id_rank_key" ON "merit_list_entries"("publication_id", "rank");
CREATE INDEX "merit_list_entries_exam_id_is_active_rank_idx" ON "merit_list_entries"("exam_id", "is_active", "rank");
CREATE INDEX "merit_list_entries_application_id_is_active_idx" ON "merit_list_entries"("application_id", "is_active");

CREATE TABLE "published_result_read_models" (
  "id" UUID NOT NULL,
  "exam_id" UUID NOT NULL,
  "exam_code" VARCHAR(40) NOT NULL,
  "exam_title" VARCHAR(200) NOT NULL,
  "publication_id" UUID NOT NULL,
  "publication_version" INTEGER NOT NULL,
  "application_id" UUID NOT NULL,
  "application_number" VARCHAR(50) NOT NULL,
  "candidate_id" UUID NOT NULL,
  "candidate_name" VARCHAR(150) NOT NULL,
  "roll_number" VARCHAR(60) NOT NULL,
  "answer_sheet_s3_key" VARCHAR(255) NOT NULL,
  "answer_sheet_checksum" VARCHAR(64) NOT NULL,
  "answer_key_version_id" UUID NOT NULL,
  "answer_key_version" INTEGER NOT NULL,
  "candidate_score_id" UUID NOT NULL,
  "scoring_algorithm_version" VARCHAR(40) NOT NULL,
  "normalization_version" VARCHAR(40) NOT NULL,
  "raw_score" DOUBLE PRECISION NOT NULL,
  "max_score" DOUBLE PRECISION NOT NULL,
  "normalized_score" DOUBLE PRECISION NOT NULL,
  "correct_count" INTEGER NOT NULL,
  "incorrect_count" INTEGER NOT NULL,
  "unattempted_count" INTEGER NOT NULL,
  "dropped_count" INTEGER NOT NULL,
  "rank" INTEGER NOT NULL,
  "total_candidates" INTEGER NOT NULL,
  "is_correction" BOOLEAN NOT NULL DEFAULT false,
  "correction_reason" VARCHAR(1000),
  "published_at" TIMESTAMP(3) NOT NULL,
  "rebuilt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "published_result_read_models_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "published_result_read_models_application_id_key" ON "published_result_read_models"("application_id");
CREATE INDEX "published_result_read_models_exam_id_rank_idx" ON "published_result_read_models"("exam_id", "rank");
CREATE INDEX "published_result_read_models_candidate_id_published_at_idx" ON "published_result_read_models"("candidate_id", "published_at" DESC);

CREATE TABLE "result_publication_audit_logs" (
  "id" UUID NOT NULL,
  "exam_id" UUID NOT NULL,
  "publication_id" UUID,
  "action" VARCHAR(60) NOT NULL,
  "actor_id" VARCHAR(120) NOT NULL,
  "reason" VARCHAR(1000),
  "details" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "result_publication_audit_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "result_publication_audit_logs_exam_id_created_at_idx" ON "result_publication_audit_logs"("exam_id", "created_at");
