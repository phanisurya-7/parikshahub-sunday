import crypto from 'crypto';
import { UnrecoverableError } from 'bullmq';
import {
  ApplicationConfirmedV1Event,
  EVENT_TYPES,
  validateDomainEvent,
} from '../config/contracts';
import { prisma } from '../config/prisma';

export const EXAM_OPS_EVENTS_CONSUMER_NAME = 'exam-operations-service.exam-ops-events';

export type ExamOpsEventOutcome =
  | { status: 'processed'; eventId: string; correlationId: string; applicationId: string }
  | { status: 'duplicate'; eventId: string; correlationId: string; applicationId: string }
  | { status: 'ignored'; eventId: string; correlationId: string; eventType: string };

function extractTraceMeta(rawData: unknown): { eventId: string; correlationId: string } {
  if (typeof rawData === 'object' && rawData !== null) {
    const record = rawData as Record<string, unknown>;
    return {
      eventId: typeof record.eventId === 'string' && record.eventId ? record.eventId : 'unknown',
      correlationId:
        typeof record.correlationId === 'string' && record.correlationId
          ? record.correlationId
          : 'unknown',
    };
  }
  return { eventId: 'unknown', correlationId: 'unknown' };
}

async function processApplicationConfirmed(
  event: ApplicationConfirmedV1Event,
  logger: Pick<Console, 'log' | 'warn' | 'error'>
): Promise<ExamOpsEventOutcome> {
  const { eventId, correlationId, payload } = event;

  const outcome = await prisma.$transaction(async (tx) => {
    // Atomic idempotency check inside the same transaction using composite PK (event_id, consumer_name)
    const claimed = await tx.$queryRaw<Array<{ event_id: string }>>`
      INSERT INTO "processed_events" ("event_id", "consumer_name")
      VALUES (${eventId}::uuid, ${EXAM_OPS_EVENTS_CONSUMER_NAME})
      ON CONFLICT ("event_id", "consumer_name") DO NOTHING
      RETURNING "event_id"
    `;

    if (claimed.length === 0) {
      return { status: 'duplicate' as const };
    }

    await tx.$executeRaw`
      INSERT INTO "confirmed_application_refs" (
        "id",
        "application_id",
        "application_number",
        "candidate_id",
        "candidate_full_name",
        "exam_id",
        "source_event_id",
        "confirmed_at",
        "created_at",
        "updated_at"
      )
      VALUES (
        ${crypto.randomUUID()}::uuid,
        ${payload.applicationId}::uuid,
        ${payload.applicationNumber},
        ${payload.candidateId}::uuid,
        ${payload.candidateSnapshot.fullName},
        ${payload.examId}::uuid,
        ${eventId}::uuid,
        ${new Date(payload.confirmedAt)},
        NOW(),
        NOW()
      )
      ON CONFLICT ("application_id") DO NOTHING
    `;

    return { status: 'processed' as const };
  });

  if (outcome.status === 'duplicate') {
    logger.log(
      `[exam-ops-consumer] Duplicate event ignored eventId=${eventId} correlationId=${correlationId} applicationId=${payload.applicationId}`
    );
    return {
      status: 'duplicate',
      eventId,
      correlationId,
      applicationId: payload.applicationId,
    };
  }

  logger.log(
    `[exam-ops-consumer] Recorded ConfirmedApplicationRef eventId=${eventId} correlationId=${correlationId} applicationId=${payload.applicationId} examId=${payload.examId}`
  );
  return {
    status: 'processed',
    eventId,
    correlationId,
    applicationId: payload.applicationId,
  };
}

/**
 * Validates and handles domain events arriving on the BullMQ exam-ops.events queue.
 * - Throws UnrecoverableError on malformed payloads or unsupported versions (no futile retries).
 * - Propagates transient/DB errors so BullMQ retries and ProcessedEvent stays uncommitted on rollback.
 */
export async function handleExamOpsEvent(
  rawData: unknown,
  deps?: { logger?: Pick<Console, 'log' | 'warn' | 'error'> }
): Promise<ExamOpsEventOutcome> {
  const logger = deps?.logger ?? console;
  const trace = extractTraceMeta(rawData);

  const validation = validateDomainEvent(rawData);
  if (!validation.valid) {
    logger.warn(
      `[exam-ops-consumer] Rejected invalid event eventId=${trace.eventId} correlationId=${trace.correlationId}: ${validation.errors.join('; ')}`
    );
    throw new UnrecoverableError(
      `Invalid or unsupported event (eventId=${trace.eventId}, correlationId=${trace.correlationId}): ${validation.errors.join('; ')}`
    );
  }

  const event = validation.value;

  if (event.eventType === EVENT_TYPES.APPLICATION_CONFIRMED) {
    return processApplicationConfirmed(event, logger);
  }

  if (event.eventType === EVENT_TYPES.EXAM_CATALOG_UPSERTED) {
    logger.log(
      `[exam-ops-consumer] Ignoring ExamCatalogUpserted.v1 in H4.3 Part 1 eventId=${event.eventId} correlationId=${event.correlationId} examId=${event.payload.examId}`
    );
    return {
      status: 'ignored',
      eventId: event.eventId,
      correlationId: event.correlationId,
      eventType: event.eventType,
    };
  }

  logger.warn(
    `[exam-ops-consumer] Unsupported eventType on exam-ops.events eventId=${event.eventId} correlationId=${event.correlationId} eventType=${event.eventType}`
  );
  throw new UnrecoverableError(
    `Unsupported eventType "${event.eventType}" (eventId=${event.eventId}, correlationId=${event.correlationId})`
  );
}
