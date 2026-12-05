import bcrypt from 'bcryptjs';
import { Queue } from 'bullmq';
import { ApplicationStatus, ExamStatus, OutboxStatus, PaymentStatus, Prisma } from '@prisma/client';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import {
  EVENT_TYPES,
  QUEUE_NAMES,
  QueueName,
} from '../config/contracts';
import { prisma } from '../config/prisma';
import { redisConnectionOptions } from '../config/redis';
import {
  buildOutboxJobId,
  BullMqQueueLike,
  calculateBackoffMs,
  ClaimedOutboxRecord,
  createPrismaOutboxStore,
  OutboxRelay,
  OutboxStore,
} from '../outbox/relay';
import { enqueueOutboxEvent } from '../outbox/writer';
import { processSimulatedCallback } from '../services/payment.service';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

function createInMemoryOutboxStore(initialRows: Array<ClaimedOutboxRecord & { status: 'PENDING' | 'PUBLISHED'; nextAttemptAt: Date; publishedAt: Date | null }>) {
  const rows = initialRows.map((r) => ({ ...r }));

  const store: OutboxStore = {
    async claimPendingBatch(limit: number, leaseMs: number): Promise<ClaimedOutboxRecord[]> {
      const now = Date.now();
      const eligible = rows
        .filter((r) => r.status === 'PENDING' && r.nextAttemptAt.getTime() <= now)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit);

      for (const row of eligible) {
        row.attempts += 1;
        row.nextAttemptAt = new Date(now + leaseMs);
      }

      return eligible.map((r) => ({
        id: r.id,
        aggregateType: r.aggregateType,
        aggregateId: r.aggregateId,
        eventType: r.eventType,
        eventVersion: r.eventVersion,
        payload: r.payload,
        attempts: r.attempts,
        createdAt: r.createdAt,
      }));
    },
    async markPublished(id: string): Promise<void> {
      const row = rows.find((r) => r.id === id && r.status === 'PENDING');
      if (row) {
        row.status = 'PUBLISHED';
        row.publishedAt = new Date();
      }
    },
    async scheduleRetry(id: string, nextAttemptAt: Date): Promise<void> {
      const row = rows.find((r) => r.id === id && r.status === 'PENDING');
      if (row) {
        row.nextAttemptAt = nextAttemptAt;
      }
    },
  };

  return { rows, store };
}

describe('OutboxRelay unit tests', () => {
  const eventId = '11111111-1111-4111-8111-111111111111';
  const baseRecord = {
    id: eventId,
    aggregateType: 'ExamApplication',
    aggregateId: 'app-1',
    eventType: EVENT_TYPES.APPLICATION_CONFIRMED,
    eventVersion: 1,
    payload: {
      applicationId: 'app-1',
      applicationNumber: 'APP-2026-0001',
      candidateId: 'cand-1',
      examId: 'exam-1',
      paymentId: 'pay-1',
      gatewayTransactionId: 'SIM-TXN-1',
      candidateSnapshot: {
        fullName: 'Aarav Sharma',
        dateOfBirth: '1999-05-15',
      },
      confirmedAt: '2026-12-06T00:00:00.000Z',
    },
    attempts: 0,
    status: 'PENDING' as const,
    nextAttemptAt: new Date(Date.now() - 1000),
    createdAt: new Date('2026-12-06T00:00:00.000Z'),
    publishedAt: null,
  };

  it('publishes pending events to configured destination queues with deterministic job IDs and marks PUBLISHED', async () => {
    const { rows, store } = createInMemoryOutboxStore([baseRecord]);
    const addedJobs: Array<{ queue: QueueName; name: string; jobId: string | undefined }> = [];

    const relay = new OutboxRelay({
      store,
      getQueue: (queueName) => ({
        async add(name, _data, opts) {
          addedJobs.push({ queue: queueName, name, jobId: opts?.jobId });
        },
        async close() {},
      }),
    });

    const result = await relay.processBatch();
    expect(result).toEqual({ claimed: 1, published: 1, failed: 0 });
    expect(rows[0].status).toBe('PUBLISHED');
    expect(rows[0].publishedAt).toBeInstanceOf(Date);
    expect(addedJobs).toEqual([
      {
        queue: QUEUE_NAMES.EXAM_OPS_EVENTS,
        name: EVENT_TYPES.APPLICATION_CONFIRMED,
        jobId: buildOutboxJobId(eventId, QUEUE_NAMES.EXAM_OPS_EVENTS),
      },
      {
        queue: QUEUE_NAMES.RESULT_EVENTS,
        name: EVENT_TYPES.APPLICATION_CONFIRMED,
        jobId: buildOutboxJobId(eventId, QUEUE_NAMES.RESULT_EVENTS),
      },
    ]);
  });

  it('retries with bounded exponential backoff on queue publishing failure and succeeds upon recovery', async () => {
    const { rows, store } = createInMemoryOutboxStore([baseRecord]);
    let failNext = true;

    const relay = new OutboxRelay({
      store,
      baseBackoffMs: 1000,
      maxBackoffMs: 16_000,
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      getQueue: () => ({
        async add() {
          if (failNext) {
            throw new Error('Redis temporarily unavailable');
          }
        },
        async close() {},
      }),
    });

    // Attempt 1 fails -> stays PENDING with future nextAttemptAt
    const first = await relay.processBatch();
    expect(first).toEqual({ claimed: 1, published: 0, failed: 1 });
    expect(rows[0].status).toBe('PENDING');
    expect(rows[0].publishedAt).toBeNull();
    expect(rows[0].attempts).toBe(1);
    expect(rows[0].nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    // Bounded exponential backoff calculation check
    expect(calculateBackoffMs(1, 1000, 16_000)).toBe(1000);
    expect(calculateBackoffMs(3, 1000, 16_000)).toBe(4000);
    expect(calculateBackoffMs(10, 1000, 16_000)).toBe(16_000);

    // Simulate retry window elapsed and Redis recovered
    rows[0].nextAttemptAt = new Date(Date.now() - 1000);
    failNext = false;

    const second = await relay.processBatch();
    expect(second).toEqual({ claimed: 1, published: 1, failed: 0 });
    expect(rows[0].status).toBe('PUBLISHED');
    expect(rows[0].attempts).toBe(2);
  });

  it('safely handles repeated and concurrent processBatch executions without duplicate publishing', async () => {
    const { rows, store } = createInMemoryOutboxStore([baseRecord]);
    let publishCalls = 0;

    const relay = new OutboxRelay({
      store,
      getQueue: () => ({
        async add() {
          publishCalls += 1;
          await new Promise((r) => setTimeout(r, 15));
        },
        async close() {},
      }),
    });

    const [r1, r2] = await Promise.all([relay.processBatch(), relay.processBatch()]);
    expect(r1).toEqual({ claimed: 1, published: 1, failed: 0 });
    expect(r2).toEqual({ claimed: 1, published: 1, failed: 0 });
    expect(publishCalls).toBe(2); // 1 event * 2 destination queues, never 4

    // Subsequent batch finds nothing left to publish
    const r3 = await relay.processBatch();
    expect(r3).toEqual({ claimed: 0, published: 0, failed: 0 });
    expect(rows[0].status).toBe('PUBLISHED');
  });

  it('rejects malformed payloads cleanly before inserting into outbox', async () => {
    const fakeTx = {
      outboxEvent: { create: vi.fn() },
    };

    await expect(
      enqueueOutboxEvent(fakeTx as any, {
        aggregateType: 'Exam',
        event: {
          eventId: '',
          eventType: EVENT_TYPES.EXAM_CATALOG_UPSERTED,
          eventVersion: 1,
          occurredAt: 'invalid',
          aggregateId: '',
          correlationId: '',
          payload: {} as any,
        },
      })
    ).rejects.toThrow(/Invalid outbox event/);
    expect(fakeTx.outboxEvent.create).not.toHaveBeenCalled();
  });
});

describe.runIf(RUN_PG)('Outbox PostgreSQL & BullMQ integration tests', () => {
  const ts = Date.now();
  let candidateId: string;
  let examId: string;
  let applicationId: string;
  let paymentId: string;
  const createdJobIds: Array<{ queue: QueueName; jobId: string }> = [];

  beforeAll(async () => {
    const cand = await prisma.candidate.create({
      data: {
        fullName: 'PG Outbox Candidate',
        email: `pg.outbox.${ts}@example.com`,
        passwordHash: await bcrypt.hash('TestPass123!', 10),
        dateOfBirth: new Date('1998-08-15T00:00:00.000Z'),
        phone: '+91 9876543299',
      },
    });
    candidateId = cand.id;

    const exam = await prisma.exam.create({
      data: {
        examCode: `PG-OUTBOX-${ts}`,
        title: 'PG Outbox Integration Exam',
        applicationStartDate: new Date(Date.now() - 3600_000),
        applicationEndDate: new Date(Date.now() + 86400_000),
        applicationFee: new Prisma.Decimal('600.00'),
        status: ExamStatus.OPEN,
      },
    });
    examId = exam.id;

    const appRow = await prisma.examApplication.create({
      data: {
        candidateId,
        examId,
        applicationNumber: `APP-OBX-${ts}`,
        status: ApplicationStatus.PAYMENT_PENDING,
      },
    });
    applicationId = appRow.id;

    const pay = await prisma.payment.create({
      data: {
        applicationId,
        amount: new Prisma.Decimal('600.00'),
        status: PaymentStatus.PENDING,
        idempotencyKey: `pg-obx-key-${ts}`,
      },
    });
    paymentId = pay.id;
  });

  afterAll(async () => {
    for (const item of createdJobIds) {
      const q = new Queue(item.queue, { connection: redisConnectionOptions });
      try {
        const job = await q.getJob(item.jobId);
        if (job) {
          await job.remove().catch(() => {
            // Job may already be locked/processed by a running consumer worker
          });
        }
      } finally {
        await q.close();
      }
    }

    await prisma.outboxEvent.deleteMany({
      where: { aggregateId: { in: [applicationId, examId].filter(Boolean) } },
    });
    if (applicationId) {
      await prisma.payment.deleteMany({ where: { applicationId } });
      await prisma.examApplication.deleteMany({ where: { id: applicationId } });
    }
    if (examId) {
      await prisma.exam.deleteMany({ where: { id: examId } });
    }
    if (candidateId) {
      await prisma.candidate.deleteMany({ where: { id: candidateId } });
    }
    await prisma.$disconnect();
  });

  it('rolls back Payment and ExamApplication if OutboxEvent insertion fails, then commits atomically and relays via SKIP LOCKED to BullMQ', async () => {
    // 1. Real DB rollback verification when outbox write fails inside the transaction
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id: paymentId },
          data: { status: PaymentStatus.SUCCESS },
        });
        await tx.examApplication.update({
          where: { id: applicationId },
          data: { status: ApplicationStatus.CONFIRMED },
        });
        await tx.outboxEvent.create({
          data: {
            id: 'invalid-uuid-forces-rollback',
            aggregateType: 'ExamApplication',
            aggregateId: applicationId,
            eventType: EVENT_TYPES.APPLICATION_CONFIRMED,
            eventVersion: 1,
            payload: {},
          },
        });
      })
    ).rejects.toThrow();

    const rolledBackPayment = await prisma.payment.findUnique({ where: { id: paymentId } });
    const rolledBackApp = await prisma.examApplication.findUnique({ where: { id: applicationId } });
    expect(rolledBackPayment?.status).toBe(PaymentStatus.PENDING);
    expect(rolledBackApp?.status).toBe(ApplicationStatus.PAYMENT_PENDING);

    // 2. Successful callback writes Payment, ExamApplication, PaymentTransition, and OutboxEvent atomically
    const cbResult = await processSimulatedCallback({
      paymentId,
      gatewayTransactionId: `PG-OBX-TXN-${ts}`,
      outcome: 'SUCCESS',
    });
    expect(cbResult.payment.status).toBe(PaymentStatus.SUCCESS);

    const pendingOutbox = await prisma.outboxEvent.findMany({
      where: { aggregateId: applicationId, eventType: EVENT_TYPES.APPLICATION_CONFIRMED },
    });
    expect(pendingOutbox).toHaveLength(1);
    expect(pendingOutbox[0].status).toBe(OutboxStatus.PENDING);

    // 3. Concurrent SKIP LOCKED claim across two stores claims the row at most once
    const store1 = createPrismaOutboxStore();
    const store2 = createPrismaOutboxStore();
    const [claim1, claim2] = await Promise.all([
      store1.claimPendingBatch(10, 30_000),
      store2.claimPendingBatch(10, 30_000),
    ]);
    const claimedForApp = [...claim1, ...claim2].filter((c) => c.aggregateId === applicationId);
    expect(claimedForApp).toHaveLength(1);

    // Reset nextAttemptAt so the real OutboxRelay publishes it to BullMQ Redis
    await prisma.outboxEvent.update({
      where: { id: pendingOutbox[0].id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });

    const relay = new OutboxRelay({ batchSize: 10 });
    const relayRes = await relay.processBatch();
    await relay.stop();

    expect(relayRes.published).toBeGreaterThanOrEqual(1);

    const publishedRow = await prisma.outboxEvent.findUnique({
      where: { id: pendingOutbox[0].id },
    });
    expect(publishedRow?.status).toBe(OutboxStatus.PUBLISHED);
    expect(publishedRow?.publishedAt).toBeInstanceOf(Date);

    // Verify BullMQ jobs landed in Redis with deterministic job IDs
    for (const queueName of [QUEUE_NAMES.EXAM_OPS_EVENTS, QUEUE_NAMES.RESULT_EVENTS] as const) {
      const jobId = buildOutboxJobId(pendingOutbox[0].id, queueName);
      createdJobIds.push({ queue: queueName, jobId });
      const q = new Queue(queueName, { connection: redisConnectionOptions });
      try {
        const job = await q.getJob(jobId);
        expect(job).toBeDefined();
        expect(job?.data.eventType).toBe(EVENT_TYPES.APPLICATION_CONFIRMED);
        expect(job?.data.payload.applicationId).toBe(applicationId);
      } finally {
        await q.close();
      }
    }
  });
});
