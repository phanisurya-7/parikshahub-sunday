-- Result Service initial schema (result_db)

CREATE TYPE "AnswerKeyStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED');
CREATE TYPE "ScoringOutcomeStatus" AS ENUM ('SCORED', 'MANUAL_REVIEW_REQUIRED');
CREATE TYPE "ScoringJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'MANUAL_REVIEW_REQUIRED', 'FAILED');
CREATE TYPE "ObjectionStatus" AS ENUM ('SUBMITTED', 'PAID', 'UNDER_REVIEW', 'ACCEPTED', 'REJECTED');
CREATE TYPE "ObjectionPaymentStatus" AS ENUM ('INITIATED', 'PAID', 'REFUNDED', 'FAILED');
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PUBLISHED');

CREATE TABLE "exam_refs" (
    "id" UUID NOT NULL,
    "source_exam_id" UUID NOT NULL,
    "exam_code" VARCHAR(40) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "status" VARCHAR(40) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "exam_refs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "exam_refs_source_exam_id_key" ON "exam_refs"("source_exam_id");
CREATE UNIQUE INDEX "exam_refs_exam_code_key" ON "exam_refs"("exam_code");
CREATE INDEX "exam_refs_status_idx" ON "exam_refs"("status");

CREATE TABLE "confirmed_application_refs" (
    "id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "application_number" VARCHAR(50) NOT NULL,
    "candidate_id" UUID NOT NULL,
    "candidate_full_name" VARCHAR(150) NOT NULL,
    "exam_id" UUID NOT NULL,
    "source_event_id" UUID NOT NULL,
    "confirmed_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "confirmed_application_refs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "confirmed_application_refs_application_id_key" ON "confirmed_application_refs"("application_id");
CREATE UNIQUE INDEX "confirmed_application_refs_source_event_id_key" ON "confirmed_application_refs"("source_event_id");
CREATE INDEX "confirmed_application_refs_exam_id_idx" ON "confirmed_application_refs"("exam_id");
CREATE INDEX "confirmed_application_refs_candidate_id_idx" ON "confirmed_application_refs"("candidate_id");

CREATE TABLE "answer_sheet_refs" (
    "id" UUID NOT NULL,
    "upload_id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "roll_number" VARCHAR(60) NOT NULL,
    "s3_bucket" VARCHAR(120) NOT NULL,
    "s3_key" VARCHAR(255) NOT NULL,
    "checksum_sha256" VARCHAR(64) NOT NULL,
    "source_event_id" UUID NOT NULL,
    "uploaded_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "answer_sheet_refs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "answer_sheet_refs_upload_id_key" ON "answer_sheet_refs"("upload_id");
CREATE UNIQUE INDEX "answer_sheet_refs_application_id_key" ON "answer_sheet_refs"("application_id");
CREATE UNIQUE INDEX "answer_sheet_refs_source_event_id_key" ON "answer_sheet_refs"("source_event_id");
CREATE INDEX "answer_sheet_refs_exam_id_idx" ON "answer_sheet_refs"("exam_id");

CREATE TABLE "answer_key_versions" (
    "id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "is_final" BOOLEAN NOT NULL DEFAULT false,
    "status" "AnswerKeyStatus" NOT NULL DEFAULT 'DRAFT',
    "questions" JSONB NOT NULL,
    "total_questions" INTEGER NOT NULL,
    "revision_note" VARCHAR(500),
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "answer_key_versions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "answer_key_versions_exam_id_version_key" ON "answer_key_versions"("exam_id", "version");
CREATE INDEX "answer_key_versions_exam_id_status_idx" ON "answer_key_versions"("exam_id", "status");

CREATE TABLE "candidate_scores" (
    "id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "roll_number" VARCHAR(60) NOT NULL,
    "answer_sheet_ref_id" UUID NOT NULL,
    "answer_key_version_id" UUID NOT NULL,
    "scoring_version" INTEGER NOT NULL DEFAULT 1,
    "status" "ScoringOutcomeStatus" NOT NULL DEFAULT 'SCORED',
    "raw_score" DOUBLE PRECISION NOT NULL,
    "max_score" DOUBLE PRECISION NOT NULL,
    "correct_count" INTEGER NOT NULL,
    "incorrect_count" INTEGER NOT NULL,
    "unattempted_count" INTEGER NOT NULL,
    "dropped_count" INTEGER NOT NULL DEFAULT 0,
    "question_breakdown" JSONB NOT NULL,
    "manual_review_reason" VARCHAR(500),
    "is_current" BOOLEAN NOT NULL DEFAULT true,
    "scored_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "candidate_scores_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "candidate_scores_answer_sheet_ref_id_fkey" FOREIGN KEY ("answer_sheet_ref_id") REFERENCES "answer_sheet_refs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "candidate_scores_answer_key_version_id_fkey" FOREIGN KEY ("answer_key_version_id") REFERENCES "answer_key_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "candidate_scores_application_id_answer_key_version_id_scoring_version_key"
  ON "candidate_scores"("application_id", "answer_key_version_id", "scoring_version");
CREATE UNIQUE INDEX "candidate_scores_one_current_per_app_idx"
  ON "candidate_scores"("exam_id", "application_id")
  WHERE "is_current" = true;
CREATE INDEX "candidate_scores_exam_id_application_id_is_current_idx"
  ON "candidate_scores"("exam_id", "application_id", "is_current");
CREATE INDEX "candidate_scores_exam_id_status_idx" ON "candidate_scores"("exam_id", "status");
CREATE INDEX "candidate_scores_answer_key_version_id_idx" ON "candidate_scores"("answer_key_version_id");

CREATE TABLE "scoring_jobs" (
    "id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "answer_sheet_ref_id" UUID NOT NULL,
    "answer_key_version_id" UUID NOT NULL,
    "bullmq_job_id" VARCHAR(180) NOT NULL,
    "correlation_id" UUID NOT NULL,
    "trigger_reason" VARCHAR(200),
    "status" "ScoringJobStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(500),
    "candidate_score_id" UUID,
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "scoring_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "scoring_jobs_answer_sheet_ref_id_fkey" FOREIGN KEY ("answer_sheet_ref_id") REFERENCES "answer_sheet_refs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "scoring_jobs_answer_key_version_id_fkey" FOREIGN KEY ("answer_key_version_id") REFERENCES "answer_key_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "scoring_jobs_bullmq_job_id_key" ON "scoring_jobs"("bullmq_job_id");
CREATE INDEX "scoring_jobs_exam_id_status_idx" ON "scoring_jobs"("exam_id", "status");
CREATE INDEX "scoring_jobs_application_id_queued_at_idx" ON "scoring_jobs"("application_id", "queued_at" DESC);

CREATE TABLE "objections" (
    "id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "answer_key_version_id" UUID NOT NULL,
    "question_id" VARCHAR(80) NOT NULL,
    "claimed_answer" VARCHAR(120) NOT NULL,
    "rationale" VARCHAR(2000) NOT NULL,
    "attachment_s3_key" VARCHAR(255),
    "fee_amount_in_paise" INTEGER NOT NULL DEFAULT 50000,
    "status" "ObjectionStatus" NOT NULL DEFAULT 'SUBMITTED',
    "reviewed_by" VARCHAR(120),
    "resolution_note" VARCHAR(1000),
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "objections_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "objections_answer_key_version_id_fkey" FOREIGN KEY ("answer_key_version_id") REFERENCES "answer_key_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "objections_exam_id_application_id_answer_key_version_id_question_id_key"
  ON "objections"("exam_id", "application_id", "answer_key_version_id", "question_id");
CREATE INDEX "objections_exam_id_status_idx" ON "objections"("exam_id", "status");
CREATE INDEX "objections_candidate_id_idx" ON "objections"("candidate_id");

CREATE TABLE "objection_payments" (
    "id" UUID NOT NULL,
    "objection_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(180) NOT NULL,
    "amount_in_paise" INTEGER NOT NULL,
    "status" "ObjectionPaymentStatus" NOT NULL DEFAULT 'INITIATED',
    "provider_ref" VARCHAR(120),
    "refund_idempotency_key" VARCHAR(180),
    "refunded_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "objection_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "objection_payments_objection_id_fkey" FOREIGN KEY ("objection_id") REFERENCES "objections"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "objection_payments_idempotency_key_key" ON "objection_payments"("idempotency_key");
CREATE UNIQUE INDEX "objection_payments_refund_idempotency_key_key" ON "objection_payments"("refund_idempotency_key");
CREATE UNIQUE INDEX "objection_payments_one_paid_or_refunded_idx"
  ON "objection_payments"("objection_id")
  WHERE "status" IN ('PAID', 'REFUNDED');
CREATE INDEX "objection_payments_objection_id_status_idx" ON "objection_payments"("objection_id", "status");

CREATE TABLE "objection_audit_logs" (
    "id" UUID NOT NULL,
    "objection_id" UUID NOT NULL,
    "actor_type" VARCHAR(40) NOT NULL,
    "actor_id" VARCHAR(120) NOT NULL,
    "from_status" VARCHAR(40),
    "to_status" VARCHAR(40) NOT NULL,
    "action" VARCHAR(80) NOT NULL,
    "note" VARCHAR(1000),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "objection_audit_logs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "objection_audit_logs_objection_id_fkey" FOREIGN KEY ("objection_id") REFERENCES "objections"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "objection_audit_logs_objection_id_created_at_idx" ON "objection_audit_logs"("objection_id", "created_at");

CREATE TABLE "processed_events" (
    "event_id" UUID NOT NULL,
    "consumer_name" VARCHAR(100) NOT NULL,
    "processed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "processed_events_pkey" PRIMARY KEY ("event_id", "consumer_name")
);
CREATE INDEX "processed_events_processed_at_idx" ON "processed_events"("processed_at");

CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "aggregate_type" VARCHAR(80) NOT NULL,
    "aggregate_id" VARCHAR(120) NOT NULL,
    "event_type" VARCHAR(80) NOT NULL,
    "event_version" INTEGER NOT NULL DEFAULT 1,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMP(3),
    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "outbox_events_status_next_attempt_at_created_at_idx" ON "outbox_events"("status", "next_attempt_at", "created_at");
CREATE INDEX "outbox_events_aggregate_type_aggregate_id_idx" ON "outbox_events"("aggregate_type", "aggregate_id");
