import { Job, Queue, Worker } from 'bullmq';
import { QUEUE_NAMES } from '../config/contracts';
import { redisConnectionOptions } from '../config/redis';
import { DeliveryTransport } from '../services/delivery.simulator';
import {
  NotificationQueueAdapter,
  processNotificationQueueJob,
} from '../services/notification.service';

export interface CreateNotificationWorkerOptions {
  queueName?: string;
  dlqQueueName?: string;
  concurrency?: number;
  transport?: DeliveryTransport;
  deliveryQueue?: NotificationQueueAdapter;
  dlqQueue?: NotificationQueueAdapter;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
}

export function createNotificationWorker(
  options: CreateNotificationWorkerOptions = {}
): Worker {
  const queueName = options.queueName ?? QUEUE_NAMES.APPLICATION_NOTIFICATIONS;
  const dlqQueueName = options.dlqQueueName ?? QUEUE_NAMES.APPLICATION_NOTIFICATIONS_DLQ;
  const logger = options.logger ?? console;

  const ownDeliveryQueue =
    options.deliveryQueue === undefined
      ? new Queue(queueName, { connection: redisConnectionOptions })
      : null;
  const ownDlqQueue =
    options.dlqQueue === undefined
      ? new Queue(dlqQueueName, { connection: redisConnectionOptions })
      : null;

  const deliveryQueue = options.deliveryQueue ?? ownDeliveryQueue!;
  const dlqQueue = options.dlqQueue ?? ownDlqQueue!;

  const worker = new Worker<unknown, unknown>(
    queueName,
    async (job: Job<unknown>) => {
      return processNotificationQueueJob(job.data, {
        transport: options.transport,
        deliveryQueue,
        dlqQueue,
        logger,
      });
    },
    {
      connection: redisConnectionOptions,
      concurrency: options.concurrency ?? 5,
    }
  );

  worker.on('failed', (job, err) => {
    logger.error(
      `[notification-worker] Job ${job?.id ?? 'unknown'} failed:`,
      err.message
    );
  });

  worker.on('closed', () => {
    if (ownDeliveryQueue) void ownDeliveryQueue.close().catch(() => {});
    if (ownDlqQueue) void ownDlqQueue.close().catch(() => {});
  });

  return worker;
}
