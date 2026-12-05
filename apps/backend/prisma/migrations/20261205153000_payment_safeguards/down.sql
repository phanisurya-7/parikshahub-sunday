-- Reversible rollback script for 20261205153000_payment_safeguards
DROP INDEX IF EXISTS "payments_one_success_per_application_idx";
ALTER TABLE "payments" DROP COLUMN IF EXISTS "status_note";
