-- AlterTable: add nullable status_note for uncertain timeout/failure details
ALTER TABLE "payments" ADD COLUMN "status_note" VARCHAR(255);

-- Safeguard: at most one SUCCESS payment can ever exist per exam application
CREATE UNIQUE INDEX "payments_one_success_per_application_idx"
ON "payments" ("application_id")
WHERE ("status" = 'SUCCESS');
