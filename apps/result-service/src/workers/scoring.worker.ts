import { Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import { EVENT_TYPES, QUEUE_NAMES, validateDomainEvent } from '../config/contracts';
import { defaultResultStorage, ResultObjectStorageAdapter } from '../config/minio';
import { prisma } from '../config/prisma';
import { redisConnectionOptions } from '../config/redis';
import {
  enqueueScoringJobsForExam,
  processScoringJob,
  ScoreSheetJobPayload,
  ScoringQueueLike,
} from '../services/scoring.service';

export const SCORING_KEY_CONSUMER_NAME = 'result-service.scoring-jobs.key-fanout';

export interface CreateScoringWorkerOptions {
  queueName?: string;
  concurrency?: number;
  lockDurationMs?: number;
  stalledIntervalMs?: number;
  storage?: ResultObjectStorageAdapter;
  scoringQueue?: ScoringQueueLike;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
  processor?: (job: Job<unknown>) => Promise<unknown>;
}

/**
 * Handles jobs delivered on `scoring.jobs`: either AnswerKeyPublished.v1 fan-out
 * events or individual SCORE_ANSWER_SHEET evaluation jobs.
 */
export async function handleScoringQueueJob(
  rawData: unknown,
  options: {
    queueName?: string;
    storage?: ResultObjectStorageAdapter;
    scoringQueue?: ScoringQueueLike;
    logger?: Pick<Console, 'log' | 'warn' | 'error'>;
  } = {}
) {
  const logger = options.logger ?? console;

  if (typeof rawData === 'object' && rawData !== null && 'eventType' in rawData) {
    const validation = validateDomainEvent(rawData);
    if (!validation.valid) {
      throw new UnrecoverableError(
        `Invalid event envelope on scoring queue: ${validation.errors.join('; ')}`
      );
    }

    const event = validation.value;
    if (event.eventType !== EVENT_TYPES.ANSWER_KEY_PUBLISHED) {
      return { status: 'ignored_event', eventType: event.eventType };
    }

    const rows = await prisma.$queryRaw<Array<{ event_id: string }>>`
      INSERT INTO "processed_events" ("event_id", "consumer_name")
      VALUES (${event.eventId}::uuid, ${SCORING_KEY_CONSUMER_NAME})
      ON CONFLICT ("event_id", "consumer_name") DO NOTHING
      RETURNING "event_id"
    `;

    if (rows.length === 0) {
      return { status: 'duplicate_key_event', eventId: event.eventId };
    }

    let ownQueue: Queue | null = null;
    const queueForFanout: ScoringQueueLike =
      options.scoringQueue ??
      (ownQueue = new Queue(options.queueName ?? QUEUE_NAMES.SCORING_JOBS, {
        connection: redisConnectionOptions,
      }));

    try {
      const fanout = await enqueueScoringJobsForExam({
        examId: event.payload.examId,
        answerKeyVersionId: event.payload.answerKeyVersionId,
        triggerReason: `ANSWER_KEY_V${event.payload.version}_PUBLISHED_EVENT`,
        queue: queueForFanout,
      });
      return { status: 'key_fanout_complete', ...fanout };
    } finally {
      if (ownQueue) {
        await ownQueue.close();
      }
    }
  }

  const candidate = rawData as Partial<ScoreSheetJobPayload> | null;
  if (!candidate || candidate.jobType !== 'SCORE_ANSWER_SHEET' || !candidate.scoringJobId) {
    throw new UnrecoverableError('Invalid job payload on scoring.jobs queue');
  }

  return processScoringJob(candidate as ScoreSheetJobPayload, {
    storage: options.storage ?? defaultResultStorage,
    logger,
  });
}

export function createScoringWorker(options: CreateScoringWorkerOptions = {}): Worker {
  const queueName = options.queueName ?? QUEUE_NAMES.SCORING_JOBS;
  const logger = options.logger ?? console;

  const worker = new Worker<unknown, unknown>(
    queueName,
    async (job: Job<unknown>) => {
      if (options.processor) {
        return options.processor(job);
      }
      return handleScoringQueueJob(job.data, {
        queueName,
        storage: options.storage,
        scoringQueue: options.scoringQueue,
        logger,
      });
    },
    {
      connection: redisConnectionOptions,
      concurrency: options.concurrency ?? 4,
      lockDuration: options.lockDurationMs ?? 30_000,
      stalledInterval: options.stalledIntervalMs ?? 5_000,
      maxStalledCount: 3,
    }
  );

  worker.on('failed', (job, err) => {
    logger.error(`[scoring-worker] Job ${job?.id ?? 'unknown'} failed:`, err.message);
  });

  return worker;
}
