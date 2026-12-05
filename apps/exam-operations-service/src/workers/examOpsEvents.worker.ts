import { Job, Worker } from 'bullmq';
import { QUEUE_NAMES } from '../config/contracts';
import { redisConnectionOptions } from '../config/redis';
import { ExamOpsEventOutcome, handleExamOpsEvent } from '../consumers/examOpsEvents.consumer';

export function createExamOpsEventsWorker(options?: {
  queueName?: string;
  concurrency?: number;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
  handler?: typeof handleExamOpsEvent;
}): Worker<unknown, ExamOpsEventOutcome> {
  const logger = options?.logger ?? console;
  const queueName = options?.queueName ?? QUEUE_NAMES.EXAM_OPS_EVENTS;
  const handler = options?.handler ?? handleExamOpsEvent;

  const worker = new Worker<unknown, ExamOpsEventOutcome>(
    queueName,
    async (job: Job<unknown, ExamOpsEventOutcome>) => {
      return handler(job.data, { logger });
    },
    {
      connection: redisConnectionOptions,
      concurrency: options?.concurrency ?? 5,
    }
  );

  worker.on('failed', (job, err) => {
    const data = (job?.data ?? {}) as Record<string, unknown>;
    logger.error(
      `[exam-ops-worker] Job failed id=${job?.id ?? 'unknown'} eventId=${String(data.eventId ?? 'unknown')} correlationId=${String(data.correlationId ?? 'unknown')} attempt=${job?.attemptsMade ?? 0}:`,
      err.message
    );
  });

  worker.on('error', (err) => {
    logger.error('[exam-ops-worker] Worker connection error:', err);
  });

  return worker;
}
