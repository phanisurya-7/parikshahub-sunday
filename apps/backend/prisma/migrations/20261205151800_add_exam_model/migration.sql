-- CreateEnum
CREATE TYPE "ExamStatus" AS ENUM ('DRAFT', 'OPEN', 'CLOSED', 'ARCHIVED');

-- AlterTable
ALTER TABLE "exam_applications" ADD COLUMN     "exam_id" UUID NOT NULL;

-- CreateTable
CREATE TABLE "exams" (
    "id" UUID NOT NULL,
    "exam_code" VARCHAR(50) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "application_start_date" TIMESTAMP(3) NOT NULL,
    "application_end_date" TIMESTAMP(3) NOT NULL,
    "application_fee" DECIMAL(10,2) NOT NULL,
    "status" "ExamStatus" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "exams_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "exams_application_window_check" CHECK ("application_end_date" > "application_start_date"),
    CONSTRAINT "exams_application_fee_check" CHECK ("application_fee" >= 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "exams_exam_code_key" ON "exams"("exam_code");

-- CreateIndex
CREATE INDEX "exams_status_idx" ON "exams"("status");

-- CreateIndex
CREATE INDEX "exams_application_start_date_application_end_date_idx" ON "exams"("application_start_date", "application_end_date");

-- CreateIndex
CREATE INDEX "exam_applications_exam_id_idx" ON "exam_applications"("exam_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_applications_candidate_id_exam_id_key" ON "exam_applications"("candidate_id", "exam_id");

-- AddForeignKey
ALTER TABLE "exam_applications" ADD CONSTRAINT "exam_applications_exam_id_fkey" FOREIGN KEY ("exam_id") REFERENCES "exams"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
