import { Queue } from 'bullmq';
import {
  createEventEnvelope,
  EVENT_QUEUE_ROUTES,
  EventType,
  ParikshaHubEvent,
  QueueName,
  validateDomainEvent,
} from '../config/contracts';
import { prisma } from '../config/prisma';
import { redisConnectionOptions } from '../config/redis';

export interface ClaimedOutboxRecord {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  eventVersion: number;
  payload: unknown;
  attempts: number;
  createdAt: Date;
}

export interface BullMqQueueLike {
  add(
    name: string,
    data: ParikshaHubEvent,
    opts?: {
      jobId?: string;
      removeOnComplete?: boolean | number;
      removeOnFail?: boolean | number;
    }
  ): Promise<unknown>;
  close(): Promise<void>;
}

export interface OutboxStore {
  claimPendingBatch(limit: number, leaseMs: number): Promise<ClaimedOutboxRecord[]>;
  markPublished(id: string): Promise<void>;
  scheduleRetry(id: string, nextAttemptAt: Date): Promise<void>;
}

export interface OutboxRelayOptions {
  batchSize?: number;
  leaseMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  pollIntervalMs?: number;
  store?: OutboxStore;
  getQueue?: (queueName: QueueName) => BullMqQueueLike;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
}

/**
 * Computes bounded exponential backoff in milliseconds from 1-based attempt count.
 */
export function calculateBackoffMs(
  attempts: number,
  baseBackoffMs = 2000,
  maxBackoffMs = 300_000
): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(baseBackoffMs * Math.pow(2, exponent), maxBackoffMs);
}

/**
 * Builds a deterministic BullMQ job ID free of colons (unsupported as custom IDs in BullMQ v5).
 */
export function buildOutboxJobId(eventId: string, queueName: QueueName): string {
  return `${eventId}__${queueName}`;
}

/**
 * Prisma-backed outbox store that uses FOR UPDATE SKIP LOCKED inside a short claim
 * transaction and releases PostgreSQL locks before any Redis/BullMQ I/O runs.
 */
export function createPrismaOutboxStore(): OutboxStore {
  return {
    async claimPendingBatch(limit: number, leaseMs: number): Promise<ClaimedOutboxRecord[]> {
      return prisma.$transaction(async (tx) => {
        return tx.$queryRaw<ClaimedOutboxRecord[]>`
          WITH claimed AS (
            SELECT id
            FROM "outbox_events"
            WHERE status = 'PENDING'::"OutboxStatus"
              AND next_attempt_at <= NOW()
            ORDER BY created_at ASC
            LIMIT ${limit}
            FOR UPDATE SKIP LOCKED
          )
          UPDATE "outbox_events" AS o
          SET attempts = o.attempts + 1,
              next_attempt_at = NOW() + (${leaseMs} * INTERVAL '1 millisecond')
          FROM claimed
          WHERE o.id = claimed.id
          RETURNING
            o.id,
            o.aggregate_type AS "aggregateType",
            o.aggregate_id AS "aggregateId",
            o.event_type AS "eventType",
            o.event_version AS "eventVersion",
            o.payload,
            o.attempts,
            o.created_at AS "createdAt"
        `;
      });
    },

    async markPublished(id: string): Promise<void> {
      await prisma.$executeRaw`
        UPDATE "outbox_events"
        SET status = 'PUBLISHED'::"OutboxStatus",
            published_at = NOW()
        WHERE id = ${id}::uuid
          AND status = 'PENDING'::"OutboxStatus"
      `;
    },

    async scheduleRetry(id: string, nextAttemptAt: Date): Promise<void> {
      await prisma.$executeRaw`
        UPDATE "outbox_events"
        SET next_attempt_at = ${nextAttemptAt}
        WHERE id = ${id}::uuid
          AND status = 'PENDING'::"OutboxStatus"
      `;
    },
  };
}

export interface RelayBatchResult {
  claimed: number;
  published: number;
  failed: number;
}

export class OutboxRelay {
  private readonly batchSize: number;
  private readonly leaseMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly pollIntervalMs: number;
  private readonly store: OutboxStore;
  private readonly ownQueues = new Map<QueueName, BullMqQueueLike>();
  private readonly getQueueFn: (queueName: QueueName) => BullMqQueueLike;
  private readonly logger: Pick<Console, 'log' | 'warn' | 'error'>;

  private timer: NodeJS.Timeout | null = null;
  private activeRun: Promise<RelayBatchResult> | null = null;
  private stopped = false;

  constructor(options: OutboxRelayOptions = {}) {
    this.batchSize = options.batchSize ?? 50;
    this.leaseMs = options.leaseMs ?? 30_000;
    this.baseBackoffMs = options.baseBackoffMs ?? 2000;
    this.maxBackoffMs = options.maxBackoffMs ?? 300_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.store = options.store ?? createPrismaOutboxStore();
    this.logger = options.logger ?? console;

    this.getQueueFn =
      options.getQueue ??
      ((queueName: QueueName) => {
        let existing = this.ownQueues.get(queueName);
        if (!existing) {
          existing = new Queue(queueName, {
            connection: redisConnectionOptions,
          }) as unknown as BullMqQueueLike;
          this.ownQueues.set(queueName, existing);
        }
        return existing;
      });
  }

  /**
   * Claims a batch of eligible PENDING events, publishes each to its BullMQ
   * destination queues outside any PostgreSQL transaction, and finalizes DB status.
   */
  async processBatch(): Promise<RelayBatchResult> {
    if (this.activeRun) {
      return this.activeRun;
    }

    this.activeRun = this.executeBatch().finally(() => {
      this.activeRun = null;
    });

    return this.activeRun;
  }

  private async executeBatch(): Promise<RelayBatchResult> {
    const records = await this.store.claimPendingBatch(this.batchSize, this.leaseMs);
    let published = 0;
    let failed = 0;

    for (const record of records) {
      try {
        const envelope = this.toValidatedEnvelope(record);
        const targetQueues = EVENT_QUEUE_ROUTES[envelope.eventType];

        for (const queueName of targetQueues) {
          const queue = this.getQueueFn(queueName);
          await queue.add(envelope.eventType, envelope, {
            jobId: buildOutboxJobId(record.id, queueName),
            removeOnComplete: 1000,
            removeOnFail: 5000,
          });
        }

        await this.store.markPublished(record.id);
        published += 1;
      } catch (err) {
        failed += 1;
        const backoffMs = calculateBackoffMs(
          record.attempts,
          this.baseBackoffMs,
          this.maxBackoffMs
        );
        const nextAttemptAt = new Date(Date.now() + backoffMs);
        await this.store.scheduleRetry(record.id, nextAttemptAt);
        this.logger.warn(
          `[outbox-relay] Failed to publish event ${record.id} (${record.eventType}), attempt ${record.attempts}, retry at ${nextAttemptAt.toISOString()}:`,
          err
        );
      }
    }

    return {
      claimed: records.length,
      published,
      failed,
    };
  }

  private toValidatedEnvelope(record: ClaimedOutboxRecord): ParikshaHubEvent {
    const eventType = record.eventType as EventType;
    if (!EVENT_QUEUE_ROUTES[eventType]) {
      throw new Error(`Unsupported outbox eventType "${record.eventType}" for event ${record.id}`);
    }

    const candidate = createEventEnvelope({
      eventId: record.id,
      eventType,
      aggregateId: record.aggregateId,
      correlationId: record.id,
      occurredAt: record.createdAt.toISOString(),
      payload: record.payload,
    });

    const validation = validateDomainEvent(candidate);
    if (!validation.valid) {
      throw new Error(
        `Invalid outbox event ${record.id} (${record.eventType}): ${validation.errors.join('; ')}`
      );
    }

    return validation.value;
  }

  start(): void {
    if (this.timer) {
      return;
    }

    this.stopped = false;
    const tick = async () => {
      if (this.stopped) {
        return;
      }
      try {
        await this.processBatch();
      } catch (err) {
        this.logger.error('[outbox-relay] Polling iteration error:', err);
      }
      if (!this.stopped) {
        this.timer = setTimeout(() => {
          void tick();
        }, this.pollIntervalMs);
      }
    };

    void tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.activeRun) {
      await this.activeRun;
    }
    await Promise.all(Array.from(this.ownQueues.values()).map((q) => q.close()));
    this.ownQueues.clear();
  }
}
