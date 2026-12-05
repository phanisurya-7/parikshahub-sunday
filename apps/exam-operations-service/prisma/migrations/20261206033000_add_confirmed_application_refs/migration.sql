-- CreateTable: idempotent read-projection of ApplicationConfirmed.v1 events in exam_ops_db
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

-- CreateIndex
CREATE UNIQUE INDEX "confirmed_application_refs_application_id_key" ON "confirmed_application_refs"("application_id");
CREATE UNIQUE INDEX "confirmed_application_refs_source_event_id_key" ON "confirmed_application_refs"("source_event_id");
CREATE INDEX "confirmed_application_refs_exam_id_idx" ON "confirmed_application_refs"("exam_id");
CREATE INDEX "confirmed_application_refs_candidate_id_idx" ON "confirmed_application_refs"("candidate_id");
CREATE INDEX "confirmed_application_refs_confirmed_at_idx" ON "confirmed_application_refs"("confirmed_at");
