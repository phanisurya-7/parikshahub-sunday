-- Initial Notification Service Schema (notification_db)

CREATE TYPE "NotificationChannel" AS ENUM ('SMS', 'EMAIL');
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'DEAD_LETTER');
CREATE TYPE "DeliveryOutcome" AS ENUM ('SUCCESS', 'FAILED');

CREATE TABLE "notifications" (
  "id" UUID NOT NULL,
  "logical_key" VARCHAR(220) NOT NULL,
  "dedup_key" VARCHAR(260) NOT NULL,
  "event_id" UUID NOT NULL,
  "event_type" VARCHAR(80) NOT NULL,
  "event_version" INTEGER NOT NULL,
  "correlation_id" UUID NOT NULL,
  "aggregate_id" VARCHAR(120) NOT NULL,
  "aggregate_sequence" INTEGER,
  "recipient_type" VARCHAR(40) NOT NULL,
  "recipient_id" VARCHAR(120) NOT NULL,
  "recipient_address" VARCHAR(255) NOT NULL,
  "channel" "NotificationChannel" NOT NULL,
  "template" VARCHAR(80) NOT NULL,
  "subject" VARCHAR(250) NOT NULL,
  "body" VARCHAR(4000) NOT NULL,
  "payload" JSONB NOT NULL,
  "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 3,
  "last_error" VARCHAR(500),
  "fallback_from_channel" "NotificationChannel",
  "fallback_triggered" BOOLEAN NOT NULL DEFAULT false,
  "sent_at" TIMESTAMP(3),
  "dead_lettered_at" TIMESTAMP(3),
  "next_attempt_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "notifications_dedup_key_key" ON "notifications"("dedup_key");
CREATE INDEX "notifications_recipient_id_created_at_idx" ON "notifications"("recipient_id", "created_at" DESC);
CREATE INDEX "notifications_event_id_idx" ON "notifications"("event_id");
CREATE INDEX "notifications_event_type_status_idx" ON "notifications"("event_type", "status");
CREATE INDEX "notifications_status_next_attempt_at_idx" ON "notifications"("status", "next_attempt_at");

CREATE TABLE "notification_delivery_attempts" (
  "id" UUID NOT NULL,
  "notification_id" UUID NOT NULL,
  "attempt_number" INTEGER NOT NULL,
  "channel" "NotificationChannel" NOT NULL,
  "provider" VARCHAR(80) NOT NULL,
  "outcome" "DeliveryOutcome" NOT NULL,
  "error_message" VARCHAR(500),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_delivery_attempts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notification_delivery_attempts_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "notification_delivery_attempts_notification_id_attempt_number_idx"
  ON "notification_delivery_attempts"("notification_id", "attempt_number");

CREATE TABLE "notification_dead_letters" (
  "id" UUID NOT NULL,
  "notification_id" UUID NOT NULL,
  "reason" VARCHAR(500) NOT NULL,
  "attempts" INTEGER NOT NULL,
  "payload" JSONB NOT NULL,
  "resolved_by" VARCHAR(120),
  "resolved_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_dead_letters_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notification_dead_letters_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "notification_dead_letters_notification_id_key" ON "notification_dead_letters"("notification_id");
CREATE INDEX "notification_dead_letters_resolved_at_idx" ON "notification_dead_letters"("resolved_at");

CREATE TABLE "aggregate_sequence_states" (
  "event_type" VARCHAR(80) NOT NULL,
  "aggregate_id" VARCHAR(120) NOT NULL,
  "last_sequence" INTEGER NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "aggregate_sequence_states_pkey" PRIMARY KEY ("event_type", "aggregate_id")
);

CREATE TABLE "processed_events" (
  "event_id" UUID NOT NULL,
  "consumer_name" VARCHAR(100) NOT NULL,
  "processed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "processed_events_pkey" PRIMARY KEY ("event_id", "consumer_name")
);
CREATE INDEX "processed_events_processed_at_idx" ON "processed_events"("processed_at");
