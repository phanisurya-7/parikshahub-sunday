import crypto from 'crypto';
import { UnrecoverableError } from 'bullmq';
import { AnswerKeyStatus, Prisma, ScoringJobStatus } from '../../generated/prisma';
import {
  AnswerSheetUploadedV1Event,
  ApplicationConfirmedV1Event,
  EVENT_TYPES,
  ExamCatalogUpsertedV1Event,
  ParikshaHubEvent,
  QUEUE_NAMES,
  validateDomainEvent,
} from '../config/contracts';
import { prisma } from '../config/prisma';
import {
  buildScoringBullMqJobId,
  ScoreSheetJobPayload,
  ScoringQueueLike,
} from '../services/scoring.service';

export const RESULT_EVENTS_CONSUMER_NAME = 'result-service.result-events';

export type ResultEventOutcome =
  | {
      status: 'processed';
      eventId: string;
      correlationId: string;
      eventType: string;
      scoringEnqueued?: boolean;
    }
  | {
      status: 'duplicate';
      eventId: string;
      correlationId: string;
      eventType: string;
      scoringEnqueued?: boolean;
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

async function runIdempotentProjection<T>(
  event: ParikshaHubEvent,
  applyWrite: (tx: Prisma.TransactionClient) => Promise<T>,
  logger: Pick<Console, 'log' | 'warn' | 'error'>
): Promise<{ claimed: true; result: T } | { claimed: false }> {
  const result = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ event_id: string }>>`
      INSERT INTO "processed_events" ("event_id", "consumer_name")
      VALUES (${event.eventId}::uuid, ${RESULT_EVENTS_CONSUMER_NAME})
      ON CONFLICT ("event_id", "consumer_name") DO NOTHING
      RETURNING "event_id"
    `;
    if (rows.length === 0) {
      return null;
    }
    const inner = await applyWrite(tx);
    return { value: inner };
  });

  if (!result) {
    logger.log(
      `[result-events-consumer] Duplicate event ignored eventType=${event.eventType} eventId=${event.eventId} correlationId=${event.correlationId}`
    );
    return { claimed: false };
  }

  logger.log(
    `[result-events-consumer] Processed eventType=${event.eventType} eventId=${event.eventId} correlationId=${event.correlationId}`
  );
  return { claimed: true, result: result.value };
}

async function handleExamCatalogUpserted(
  event: ExamCatalogUpsertedV1Event,
  logger: Pick<Console, 'log' | 'warn' | 'error'>
): Promise<ResultEventOutcome> {
  const { payload, eventId, correlationId, eventType } = event;

  const outcome = await runIdempotentProjection(
    event,
    async (tx) => {
      await tx.examRef.upsert({
        where: { sourceExamId: payload.examId },
        create: {
          sourceExamId: payload.examId,
          examCode: payload.examCode,
          title: payload.title,
          status: payload.status,
        },
        update: {
          examCode: payload.examCode,
          title: payload.title,
          status: payload.status,
        },
      });
    },
    logger
  );

  return {
    status: outcome.claimed ? 'processed' : 'duplicate',
    eventId,
    correlationId,
    eventType,
  };
}

async function handleApplicationConfirmed(
  event: ApplicationConfirmedV1Event,
  logger: Pick<Console, 'log' | 'warn' | 'error'>
): Promise<ResultEventOutcome> {
  const { payload, eventId, correlationId, eventType } = event;

  const outcome = await runIdempotentProjection(
    event,
    async (tx) => {
      await tx.confirmedApplicationRef.upsert({
        where: { applicationId: payload.applicationId },
        create: {
          applicationId: payload.applicationId,
          applicationNumber: payload.applicationNumber,
          candidateId: payload.candidateId,
          candidateFullName: payload.candidateSnapshot.fullName,
          candidateEmail: payload.candidateSnapshot.email ?? null,
          candidatePhone: payload.candidateSnapshot.phone ?? null,
          examId: payload.examId,
          sourceEventId: eventId,
          confirmedAt: new Date(payload.confirmedAt),
        },
        update: {
          applicationNumber: payload.applicationNumber,
          candidateId: payload.candidateId,
          candidateFullName: payload.candidateSnapshot.fullName,
          ...(payload.candidateSnapshot.email ? { candidateEmail: payload.candidateSnapshot.email } : {}),
          ...(payload.candidateSnapshot.phone ? { candidatePhone: payload.candidateSnapshot.phone } : {}),
          examId: payload.examId,
          confirmedAt: new Date(payload.confirmedAt),
        },
      });
    },
    logger
  );

  return {
    status: outcome.claimed ? 'processed' : 'duplicate',
    eventId,
    correlationId,
    eventType,
  };
}

async function handleAnswerSheetUploaded(
  event: AnswerSheetUploadedV1Event,
  options: { scoringQueue?: ScoringQueueLike; logger: Pick<Console, 'log' | 'warn' | 'error'> }
): Promise<ResultEventOutcome> {
  const { payload, eventId, correlationId, eventType } = event;

  const outcome = await runIdempotentProjection(
    event,
    async (tx) => {
      const sheetRef = await tx.answerSheetRef.upsert({
        where: { applicationId: payload.applicationId },
        create: {
          uploadId: payload.uploadId,
          examId: payload.examId,
          applicationId: payload.applicationId,
          rollNumber: payload.rollNumber,
          s3Bucket: payload.s3Bucket,
          s3Key: payload.s3Key,
          checksumSha256: payload.checksumSha256,
          sourceEventId: eventId,
          uploadedAt: new Date(payload.uploadedAt),
        },
        update: {
          uploadId: payload.uploadId,
          rollNumber: payload.rollNumber,
          s3Bucket: payload.s3Bucket,
          s3Key: payload.s3Key,
          checksumSha256: payload.checksumSha256,
          uploadedAt: new Date(payload.uploadedAt),
        },
      });

      const publishedKey = await tx.answerKeyVersion.findFirst({
        where: { examId: payload.examId, status: AnswerKeyStatus.PUBLISHED },
        orderBy: [{ version: 'desc' }],
      });

      if (!publishedKey) {
        return { jobToEnqueue: null as ScoreSheetJobPayload | null };
      }

      const bullmqJobId = buildScoringBullMqJobId(
        payload.examId,
        payload.applicationId,
        publishedKey.id,
        1
      );
      const existingJob = await tx.scoringJob.findUnique({ where: { bullmqJobId } });
      if (existingJob) {
        return { jobToEnqueue: null as ScoreSheetJobPayload | null };
      }

      const jobRow = await tx.scoringJob.create({
        data: {
          examId: payload.examId,
          applicationId: payload.applicationId,
          answerSheetRefId: sheetRef.id,
          answerKeyVersionId: publishedKey.id,
          bullmqJobId,
          correlationId: event.correlationId || crypto.randomUUID(),
          triggerReason: `ANSWER_SHEET_UPLOADED_V${publishedKey.version}`,
          status: ScoringJobStatus.QUEUED,
        },
      });

      return {
        jobToEnqueue: {
          jobType: 'SCORE_ANSWER_SHEET',
          scoringJobId: jobRow.id,
          examId: payload.examId,
          applicationId: payload.applicationId,
          answerSheetRefId: sheetRef.id,
          answerKeyVersionId: publishedKey.id,
          scoringVersion: 1,
          correlationId: jobRow.correlationId,
          triggerReason: jobRow.triggerReason ?? 'ANSWER_SHEET_UPLOADED',
        } satisfies ScoreSheetJobPayload,
      };
    },
    options.logger
  );

  let scoringEnqueued = false;
  if (outcome.claimed && outcome.result.jobToEnqueue && options.scoringQueue) {
    const jobPayload = outcome.result.jobToEnqueue;
    await options.scoringQueue.add('SCORE_ANSWER_SHEET', jobPayload, {
      jobId: buildScoringBullMqJobId(
        jobPayload.examId,
        jobPayload.applicationId,
        jobPayload.answerKeyVersionId,
        jobPayload.scoringVersion
      ),
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
    scoringEnqueued = true;
  }

  return {
    status: outcome.claimed ? 'processed' : 'duplicate',
    eventId,
    correlationId,
    eventType,
    scoringEnqueued,
  };
}

/**
 * Validates and processes domain events delivered on the `result.events` queue.
 */
export async function processResultDomainEvent(
  rawData: unknown,
  options: {
    scoringQueue?: ScoringQueueLike;
    logger?: Pick<Console, 'log' | 'warn' | 'error'>;
  } = {}
): Promise<ResultEventOutcome> {
  const logger = options.logger ?? console;
  const validation = validateDomainEvent(rawData);

  if (!validation.valid) {
    const trace = extractTraceMeta(rawData);
    throw new UnrecoverableError(
      `Invalid event envelope on ${QUEUE_NAMES.RESULT_EVENTS} eventId=${trace.eventId}: ${validation.errors.join('; ')}`
    );
  }

  const event = validation.value;

  switch (event.eventType) {
    case EVENT_TYPES.EXAM_CATALOG_UPSERTED:
      return handleExamCatalogUpserted(event, logger);
    case EVENT_TYPES.APPLICATION_CONFIRMED:
      return handleApplicationConfirmed(event, logger);
    case EVENT_TYPES.ANSWER_SHEET_UPLOADED:
      return handleAnswerSheetUploaded(event, { scoringQueue: options.scoringQueue, logger });
    case EVENT_TYPES.ANSWER_SHEET_SCORED: {
      const outcome = await runIdempotentProjection(event, async () => {}, logger);
      return {
        status: outcome.claimed ? 'processed' : 'duplicate',
        eventId: event.eventId,
        correlationId: event.correlationId,
        eventType: event.eventType,
      };
    }
    default:
      logger.warn(
        `[result-events-consumer] Ignoring non-subscribed eventType=${event.eventType} eventId=${event.eventId}`
      );
      return {
        status: 'duplicate',
        eventId: event.eventId,
        correlationId: event.correlationId,
        eventType: event.eventType,
      };
  }
}
