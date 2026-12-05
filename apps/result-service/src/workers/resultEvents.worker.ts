import { Job, Queue, Worker } from 'bullmq';
import { QUEUE_NAMES } from '../config/contracts';
import { redisConnectionOptions } from '../config/redis';
import { processResultDomainEvent, ResultEventOutcome } from '../consumers/resultEvents.consumer';
import { ScoringQueueLike } from '../services/scoring.service';

export interface CreateResultEventsWorkerOptions {
  queueName?: string;
  concurrency?: number;
  scoringQueue?: ScoringQueueLike;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
}

export function createResultEventsWorker(options: CreateResultEventsWorkerOptions = {}): Worker {
  const queueName = options.queueName ?? QUEUE_NAMES.RESULT_EVENTS;
  const logger = options.logger ?? console;
  const ownScoringQueue =
    options.scoringQueue === undefined
      ? new Queue(QUEUE_NAMES.SCORING_JOBS, { connection: redisConnectionOptions })
      : null;
  const scoringQueue: ScoringQueueLike = options.scoringQueue ?? ownScoringQueue!;

  const worker = new Worker<unknown, ResultEventOutcome>(
    queueName,
    async (job: Job<unknown>) => {
      return processResultDomainEvent(job.data, { scoringQueue, logger });
    },
    {
      connection: redisConnectionOptions,
      concurrency: options.concurrency ?? 5,
    }
  );

  worker.on('failed', (job, err) => {
    logger.error(`[result-events-worker] Job ${job?.id ?? 'unknown'} failed:`, err.message);
  });

  if (ownScoringQueue) {
    worker.on('closed', () => {
      void ownScoringQueue.close().catch(() => {});
    });
  }

  return worker;
}
