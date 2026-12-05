-- Reversible rollback script for 20261205162500_payment_transitions
ALTER TABLE "payment_transitions" DROP CONSTRAINT IF EXISTS "payment_transitions_payment_id_fkey";
DROP INDEX IF EXISTS "payment_transitions_created_at_idx";
DROP INDEX IF EXISTS "payment_transitions_payment_id_idx";
DROP TABLE IF EXISTS "payment_transitions";
