-- CreateTable: payment_transitions audit log for status transitions
CREATE TABLE "payment_transitions" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "from_status" "PaymentStatus",
    "to_status" "PaymentStatus" NOT NULL,
    "event_type" VARCHAR(60) NOT NULL,
    "gateway_transaction_id" VARCHAR(120),
    "note" VARCHAR(255),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_transitions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payment_transitions_payment_id_idx" ON "payment_transitions"("payment_id");

-- CreateIndex
CREATE INDEX "payment_transitions_created_at_idx" ON "payment_transitions"("created_at");

-- AddForeignKey
ALTER TABLE "payment_transitions" ADD CONSTRAINT "payment_transitions_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
