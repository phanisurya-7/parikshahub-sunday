import crypto from 'crypto';
import { UnrecoverableError } from 'bullmq';
import { Prisma } from '../../generated/prisma';
import {
  ApplicationConfirmedV1Event,
  EVENT_TYPES,
  ExamCatalogUpsertedV1Event,
  ParikshaHubEvent,
  validateDomainEvent,
} from '../config/contracts';
import { prisma } from '../config/prisma';

export const EXAM_OPS_EVENTS_CONSUMER_NAME = 'exam-operations-service.exam-ops-events';

export type ExamOpsEventOutcome =
  | {
      status: 'processed';
      eventId: string;
      correlationId: string;
      eventType: string;
      applicationId?: string;
      examId?: string;
    }
  | {
      status: 'duplicate';
      eventId: string;
      correlationId: string;
      eventType: string;
      applicationId?: string;
      examId?: string;
    };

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

/**
 * Atomically claims (eventId, consumerName) in processed_events and applies the
 * consumer-specific projection write inside the same PostgreSQL transaction.
 */
async function runIdempotentProjection(
  event: ParikshaHubEvent,
  contextMeta: { label: string; extra: Partial<Pick<ExamOpsEventOutcome, 'applicationId' | 'examId'>> },
  applyWrite: (tx: Prisma.TransactionClient) => Promise<void>,
  logger: Pick<Console, 'log' | 'warn' | 'error'>
): Promise<ExamOpsEventOutcome> {
  const { eventId, correlationId, eventType } = event;

  const claimed = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ event_id: string }>>`
      INSERT INTO "processed_events" ("event_id", "consumer_name")
      VALUES (${eventId}::uuid, ${EXAM_OPS_EVENTS_CONSUMER_NAME})
      ON CONFLICT ("event_id", "consumer_name") DO NOTHING
      RETURNING "event_id"
    `;

    if (rows.length === 0) {
      return false;
    }

    await applyWrite(tx);
    return true;
  });

  if (!claimed) {
    logger.log(
      `[exam-ops-consumer] Duplicate event ignored eventType=${eventType} eventId=${eventId} correlationId=${correlationId} ${contextMeta.label}`
    );
    return {
      status: 'duplicate',
      eventId,
      correlationId,
      eventType,
      ...contextMeta.extra,
    };
  }

  logger.log(
    `[exam-ops-consumer] Processed eventType=${eventType} eventId=${eventId} correlationId=${correlationId} ${contextMeta.label}`
  );
  return {
    status: 'processed',
    eventId,
    correlationId,
    eventType,
    ...contextMeta.extra,
  };
}

async function processApplicationConfirmed(
  event: ApplicationConfirmedV1Event,
  logger: Pick<Console, 'log' | 'warn' | 'error'>
): Promise<ExamOpsEventOutcome> {
  const { eventId, payload } = event;

  return runIdempotentProjection(
    event,
    {
      label: `applicationId=${payload.applicationId} examId=${payload.examId}`,
      extra: { applicationId: payload.applicationId, examId: payload.examId },
    },
    async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "confirmed_application_refs" (
          "id",
          "application_id",
          "application_number",
          "candidate_id",
          "candidate_full_name",
          "candidate_email",
          "candidate_phone",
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
          ${payload.candidateSnapshot.email ?? null},
          ${payload.candidateSnapshot.phone ?? null},
          ${payload.examId}::uuid,
          ${eventId}::uuid,
          ${new Date(payload.confirmedAt)},
          NOW(),
          NOW()
        )
        ON CONFLICT ("application_id") DO NOTHING
      `;
    },
    logger
  );
}

async function processExamCatalogUpserted(
  event: ExamCatalogUpsertedV1Event,
  logger: Pick<Console, 'log' | 'warn' | 'error'>
): Promise<ExamOpsEventOutcome> {
  const { payload } = event;

  return runIdempotentProjection(
    event,
    {
      label: `examId=${payload.examId} examCode=${payload.examCode} status=${payload.status}`,
      extra: { examId: payload.examId },
    },
    async (tx) => {
      // Note: ExamCatalogUpserted.v1 has no source aggregate version/sequence number,
      // so distinct events apply in BullMQ arrival order while duplicate eventIds are
      // deduplicated atomically via processed_events.
      await tx.$executeRaw`
        INSERT INTO "exam_refs" (
          "id",
          "source_exam_id",
          "exam_code",
          "title",
          "status",
          "created_at",
          "updated_at"
        )
        VALUES (
          ${crypto.randomUUID()}::uuid,
          ${payload.examId}::uuid,
          ${payload.examCode},
          ${payload.title},
          ${payload.status}::"ExamRefStatus",
          NOW(),
          NOW()
        )
        ON CONFLICT ("source_exam_id") DO UPDATE SET
          "exam_code" = EXCLUDED."exam_code",
          "title" = EXCLUDED."title",
          "status" = EXCLUDED."status",
          "updated_at" = NOW()
      `;
    },
    logger
  );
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
    return processExamCatalogUpserted(event, logger);
  }

  logger.warn(
    `[exam-ops-consumer] Unsupported eventType on exam-ops.events eventId=${event.eventId} correlationId=${event.correlationId} eventType=${event.eventType}`
  );
  throw new UnrecoverableError(
    `Unsupported eventType "${event.eventType}" (eventId=${event.eventId}, correlationId=${event.correlationId})`
  );
}
