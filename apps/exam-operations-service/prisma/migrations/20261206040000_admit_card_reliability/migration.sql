-- CreateEnum
CREATE TYPE "AdmitCardJobStatus" AS ENUM ('QUEUED', 'PROCESSING', 'ISSUED', 'FAILED');

-- CreateTable: tracks queued, processing, issued, and failed admit-card generation jobs
CREATE TABLE "admit_card_jobs" (
    "id" UUID NOT NULL,
    "allocation_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "target_version" INTEGER NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 10,
    "is_regeneration" BOOLEAN NOT NULL DEFAULT false,
    "bullmq_job_id" VARCHAR(180) NOT NULL,
    "correlation_id" UUID NOT NULL,
    "reason" VARCHAR(300),
    "status" "AdmitCardJobStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(500),
    "admit_card_id" UUID,
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admit_card_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admit_card_jobs_bullmq_job_id_key" ON "admit_card_jobs"("bullmq_job_id");
CREATE INDEX "admit_card_jobs_exam_id_status_idx" ON "admit_card_jobs"("exam_id", "status");
CREATE INDEX "admit_card_jobs_application_id_queued_at_idx" ON "admit_card_jobs"("application_id", "queued_at" DESC);

-- Safeguard: at most ONE active ISSUED admit card can ever exist per allocation
CREATE UNIQUE INDEX "admit_cards_one_active_issued_per_allocation_idx"
ON "admit_cards" ("allocation_id")
WHERE ("status" = 'ISSUED');
