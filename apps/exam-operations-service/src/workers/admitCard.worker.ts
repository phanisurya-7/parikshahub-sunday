import { Job, Worker } from 'bullmq';
import { QUEUE_NAMES } from '../config/contracts';
import { redisConnectionOptions } from '../config/redis';
import {
  AdmitCardJobPayload,
  processAdmitCardJob,
} from '../admitCards/service';

export function createAdmitCardWorker(options?: {
  queueName?: string;
  concurrency?: number;
  lockDuration?: number;
  stalledInterval?: number;
  maxStalledCount?: number;
  processor?: typeof processAdmitCardJob;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
}): Worker<AdmitCardJobPayload, unknown> {
  const logger = options?.logger ?? console;
  const queueName = options?.queueName ?? QUEUE_NAMES.ADMIT_CARD_JOBS;
  const processor = options?.processor ?? processAdmitCardJob;

  const worker = new Worker<AdmitCardJobPayload, unknown>(
    queueName,
    async (job: Job<AdmitCardJobPayload, unknown>) => {
      return processor(job.data, { logger });
    },
    {
      connection: redisConnectionOptions,
      concurrency: options?.concurrency ?? 4,
      lockDuration: options?.lockDuration ?? 30_000,
      stalledInterval: options?.stalledInterval ?? 30_000,
      maxStalledCount: options?.maxStalledCount ?? 2,
    }
  );

  worker.on('stalled', (jobId) => {
    logger.warn(`[admit-card-worker] Detected stalled jobId=${jobId}; BullMQ recovering`);
  });

  worker.on('failed', (job, err) => {
    logger.error(
      `[admit-card-worker] Job failed jobId=${job?.id ?? 'unknown'} applicationId=${job?.data?.applicationId ?? 'unknown'} correlationId=${job?.data?.correlationId ?? 'unknown'} attempt=${job?.attemptsMade ?? 0}:`,
      err.message
    );
  });

  worker.on('error', (err) => {
    logger.error('[admit-card-worker] Worker connection error:', err);
  });

  return worker;
}
