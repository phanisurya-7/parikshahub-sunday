-- CreateEnum
CREATE TYPE "ExamRefStatus" AS ENUM ('DRAFT', 'OPEN', 'CLOSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "AllocationStatus" AS ENUM ('ALLOCATED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AdmitCardStatus" AS ENUM ('PENDING', 'ISSUED', 'REVOKED');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PUBLISHED');

-- CreateTable
CREATE TABLE "exam_refs" (
    "id" UUID NOT NULL,
    "source_exam_id" UUID NOT NULL,
    "exam_code" VARCHAR(50) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "status" "ExamRefStatus" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "exam_refs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_centres" (
    "id" UUID NOT NULL,
    "centre_code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "address" TEXT NOT NULL,
    "district" VARCHAR(120) NOT NULL,
    "total_capacity" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "exam_centres_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "exam_centres_total_capacity_check" CHECK ("total_capacity" > 0)
);

-- CreateTable
CREATE TABLE "centre_allocations" (
    "id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "centre_id" UUID NOT NULL,
    "seat_number" VARCHAR(40) NOT NULL,
    "roll_number" VARCHAR(60) NOT NULL,
    "allocation_status" "AllocationStatus" NOT NULL DEFAULT 'ALLOCATED',
    "allocation_version" INTEGER NOT NULL DEFAULT 1,
    "allocated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "centre_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admit_cards" (
    "id" UUID NOT NULL,
    "allocation_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" "AdmitCardStatus" NOT NULL DEFAULT 'PENDING',
    "object_key" VARCHAR(255) NOT NULL,
    "checksum_sha256" VARCHAR(64) NOT NULL,
    "issued_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admit_cards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_events" (
    "event_id" UUID NOT NULL,
    "consumer_name" VARCHAR(100) NOT NULL,
    "processed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_events_pkey" PRIMARY KEY ("event_id","consumer_name")
);

-- CreateTable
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

-- CreateIndex
CREATE UNIQUE INDEX "exam_refs_source_exam_id_key" ON "exam_refs"("source_exam_id");
CREATE INDEX "exam_refs_exam_code_idx" ON "exam_refs"("exam_code");
CREATE INDEX "exam_refs_status_idx" ON "exam_refs"("status");

-- CreateIndex
CREATE UNIQUE INDEX "exam_centres_centre_code_key" ON "exam_centres"("centre_code");
CREATE INDEX "exam_centres_district_is_active_idx" ON "exam_centres"("district", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "centre_allocations_exam_id_application_id_key" ON "centre_allocations"("exam_id", "application_id");
CREATE UNIQUE INDEX "centre_allocations_exam_id_centre_id_seat_number_key" ON "centre_allocations"("exam_id", "centre_id", "seat_number");
CREATE UNIQUE INDEX "centre_allocations_exam_id_roll_number_key" ON "centre_allocations"("exam_id", "roll_number");
CREATE INDEX "centre_allocations_candidate_id_idx" ON "centre_allocations"("candidate_id");
CREATE INDEX "centre_allocations_centre_id_idx" ON "centre_allocations"("centre_id");
CREATE INDEX "centre_allocations_allocation_status_idx" ON "centre_allocations"("allocation_status");

-- CreateIndex
CREATE UNIQUE INDEX "admit_cards_allocation_id_version_key" ON "admit_cards"("allocation_id", "version");
CREATE INDEX "admit_cards_application_id_idx" ON "admit_cards"("application_id");
CREATE INDEX "admit_cards_candidate_id_idx" ON "admit_cards"("candidate_id");
CREATE INDEX "admit_cards_exam_id_status_idx" ON "admit_cards"("exam_id", "status");

-- CreateIndex
CREATE INDEX "processed_events_processed_at_idx" ON "processed_events"("processed_at");

-- CreateIndex
CREATE INDEX "outbox_events_status_next_attempt_at_created_at_idx" ON "outbox_events"("status", "next_attempt_at", "created_at");
CREATE INDEX "outbox_events_aggregate_type_aggregate_id_idx" ON "outbox_events"("aggregate_type", "aggregate_id");

-- AddForeignKey
ALTER TABLE "centre_allocations" ADD CONSTRAINT "centre_allocations_centre_id_fkey" FOREIGN KEY ("centre_id") REFERENCES "exam_centres"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_allocation_id_fkey" FOREIGN KEY ("allocation_id") REFERENCES "centre_allocations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
