import crypto from 'crypto';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createEventEnvelope, EVENT_TYPES, QUEUE_NAMES } from '../config/contracts';
import { prisma } from '../config/prisma';
import { redis, redisConnectionOptions } from '../config/redis';
import {
  EXAM_OPS_EVENTS_CONSUMER_NAME,
  handleExamOpsEvent,
} from '../consumers/examOpsEvents.consumer';
import { createExamOpsEventsWorker } from '../workers/examOpsEvents.worker';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

describe.runIf(RUN_PG)('ApplicationConfirmed Consumer PostgreSQL & BullMQ Integration Tests', () => {
  const ts = Date.now();
  const examId = crypto.randomUUID();
  const createdEventIds: string[] = [];
  const createdApplicationIds: string[] = [];
  const createdExamIds: string[] = [];
  const queueName = `${QUEUE_NAMES.EXAM_OPS_EVENTS}.test.${ts}`;

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    const q = new Queue(queueName, { connection: redisConnectionOptions });
    try {
      await q.obliterate({ force: true }).catch(() => {});
    } finally {
      await q.close();
    }

    if (createdEventIds.length > 0) {
      await prisma.processedEvent.deleteMany({
        where: {
          eventId: { in: createdEventIds },
          consumerName: EXAM_OPS_EVENTS_CONSUMER_NAME,
        },
      });
    }
    if (createdApplicationIds.length > 0) {
      await prisma.confirmedApplicationRef.deleteMany({
        where: { applicationId: { in: createdApplicationIds } },
      });
    }
    if (createdExamIds.length > 0) {
      await prisma.examRef.deleteMany({
        where: { sourceExamId: { in: createdExamIds } },
      });
    }
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
  });

  function buildExamCatalogEvent(overrides?: {
    examId?: string;
    examCode?: string;
    title?: string;
    status?: 'DRAFT' | 'OPEN' | 'CLOSED' | 'ARCHIVED';
  }) {
    const eventId = crypto.randomUUID();
    const targetExamId = overrides?.examId ?? crypto.randomUUID();
    createdEventIds.push(eventId);
    if (!createdExamIds.includes(targetExamId)) {
      createdExamIds.push(targetExamId);
    }

    return createEventEnvelope({
      eventId,
      correlationId: eventId,
      eventType: EVENT_TYPES.EXAM_CATALOG_UPSERTED,
      aggregateId: targetExamId,
      payload: {
        examId: targetExamId,
        examCode: overrides?.examCode ?? `EX-PG-${ts}`,
        title: overrides?.title ?? 'PG Integration Exam',
        status: overrides?.status ?? 'OPEN',
        applicationStartDate: '2026-12-01T00:00:00.000Z',
        applicationEndDate: '2026-12-31T23:59:59.000Z',
        applicationFee: '500.00',
      },
    });
  }

  function buildEvent() {
    const eventId = crypto.randomUUID();
    const applicationId = crypto.randomUUID();
    const candidateId = crypto.randomUUID();
    createdEventIds.push(eventId);
    createdApplicationIds.push(applicationId);

    return createEventEnvelope({
      eventId,
      correlationId: eventId,
      eventType: EVENT_TYPES.APPLICATION_CONFIRMED,
      aggregateId: applicationId,
      payload: {
        applicationId,
        applicationNumber: `APP-CON-${ts}-${createdEventIds.length}`,
        candidateId,
        examId,
        paymentId: crypto.randomUUID(),
        gatewayTransactionId: `SIM-${ts}`,
        candidateSnapshot: {
          fullName: 'Consumer Integration Candidate',
          dateOfBirth: '1999-05-15',
        },
        confirmedAt: new Date().toISOString(),
      },
    });
  }

  it('handles concurrent duplicate deliveries atomically without duplicate refs or allocations', async () => {
    const event = buildEvent();

    const [r1, r2, r3] = await Promise.all([
      handleExamOpsEvent(event),
      handleExamOpsEvent(event),
      handleExamOpsEvent(event),
    ]);

    const statuses = [r1.status, r2.status, r3.status].sort();
    expect(statuses).toEqual(['duplicate', 'duplicate', 'processed']);

    const refRows = await prisma.confirmedApplicationRef.findMany({
      where: { applicationId: event.payload.applicationId },
    });
    expect(refRows).toHaveLength(1);
    expect(refRows[0].sourceEventId).toBe(event.eventId);

    const processedRows = await prisma.processedEvent.findMany({
      where: {
        eventId: event.eventId,
        consumerName: EXAM_OPS_EVENTS_CONSUMER_NAME,
      },
    });
    expect(processedRows).toHaveLength(1);

    // Explicitly verify NO centre allocation was automatically created
    const allocCount = await prisma.centreAllocation.count({
      where: { applicationId: event.payload.applicationId },
    });
    expect(allocCount).toBe(0);
  });

  it('rolls back ProcessedEvent on DB failure so BullMQ retry succeeds, and resumes cleanly after worker restart', async () => {
    // 1. Verify rollback atomicity if confirmed_application_refs insert fails inside transaction
    const failEvent = buildEvent();
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          INSERT INTO "processed_events" ("event_id", "consumer_name")
          VALUES (${failEvent.eventId}::uuid, ${EXAM_OPS_EVENTS_CONSUMER_NAME})
        `;
        // Cause constraint failure on confirmed_application_refs via invalid UUID cast
        await tx.$executeRaw`
          INSERT INTO "confirmed_application_refs" ("id", "application_id", "application_number", "candidate_id", "candidate_full_name", "exam_id", "source_event_id", "confirmed_at", "created_at", "updated_at")
          VALUES ('not-a-uuid'::uuid, ${failEvent.payload.applicationId}::uuid, 'X', ${failEvent.payload.candidateId}::uuid, 'X', ${examId}::uuid, ${failEvent.eventId}::uuid, NOW(), NOW(), NOW())
        `;
      })
    ).rejects.toThrow();

    // ProcessedEvent must NOT be marked processed after rollback
    const afterRollback = await prisma.processedEvent.findUnique({
      where: {
        eventId_consumerName: {
          eventId: failEvent.eventId,
          consumerName: EXAM_OPS_EVENTS_CONSUMER_NAME,
        },
      },
    });
    expect(afterRollback).toBeNull();

    // 2. BullMQ transient failure -> retry -> worker restart test using real BullMQ Queue + Worker
    const queue = new Queue(queueName, { connection: redisConnectionOptions });
    const eventA = buildEvent();
    const eventB = buildEvent();
    const jobAId = `${eventA.eventId}__A`;
    const jobBId = `${eventB.eventId}__B`;

    // Inject a transient failure on the first BullMQ attempt without mutating PrismaClient proxy
    let failedOnce = false;
    const worker1 = createExamOpsEventsWorker({
      queueName,
      concurrency: 1,
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      handler: async (data, deps) => {
        if (!failedOnce) {
          failedOnce = true;
          throw new Error('Transient DB connection error');
        }
        return handleExamOpsEvent(data, deps);
      },
    });
    await worker1.waitUntilReady();

    try {
      await queue.add(EVENT_TYPES.APPLICATION_CONFIRMED, eventA, {
        jobId: jobAId,
        attempts: 3,
        backoff: { type: 'fixed', delay: 200 },
      });

      await vi.waitFor(
        async () => {
          const row = await prisma.confirmedApplicationRef.findUnique({
            where: { applicationId: eventA.payload.applicationId },
          });
          expect(row).not.toBeNull();
        },
        { timeout: 10_000, interval: 100 }
      );
    } finally {
      await worker1.close();
    }

    // Worker restarted -> processes job B queued while worker was stopped
    await queue.add(EVENT_TYPES.APPLICATION_CONFIRMED, eventB, {
      jobId: jobBId,
      attempts: 2,
    });

    const worker2 = createExamOpsEventsWorker({
      queueName,
      concurrency: 1,
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await worker2.waitUntilReady();

    try {
      await vi.waitFor(
        async () => {
          const row = await prisma.confirmedApplicationRef.findUnique({
            where: { applicationId: eventB.payload.applicationId },
          });
          expect(row).not.toBeNull();
        },
        { timeout: 10_000, interval: 100 }
      );
    } finally {
      await worker2.close();
      await queue.close();
    }
  }, 20_000);

  it('synchronizes ExamRef on ExamCatalogUpserted.v1 create/update, handles concurrent duplicates, and retries DB failure via BullMQ', async () => {
    const sourceExamId = crypto.randomUUID();
    const createEvent = buildExamCatalogEvent({
      examId: sourceExamId,
      examCode: `EX-SYNC-${ts}`,
      title: 'Initial Exam Title',
      status: 'DRAFT',
    });

    // 1. Concurrent duplicate delivery -> 1 processed, 2 duplicates, single ExamRef created
    const [d1, d2, d3] = await Promise.all([
      handleExamOpsEvent(createEvent),
      handleExamOpsEvent(createEvent),
      handleExamOpsEvent(createEvent),
    ]);
    expect([d1.status, d2.status, d3.status].sort()).toEqual(['duplicate', 'duplicate', 'processed']);

    const createdRef = await prisma.examRef.findUnique({ where: { sourceExamId } });
    expect(createdRef).toMatchObject({
      sourceExamId,
      examCode: `EX-SYNC-${ts}`,
      title: 'Initial Exam Title',
      status: 'DRAFT',
    });

    // 2. Updated event -> updates existing ExamRef
    const updateEvent = buildExamCatalogEvent({
      examId: sourceExamId,
      examCode: `EX-SYNC-${ts}`,
      title: 'Updated Open Exam Title',
      status: 'OPEN',
    });
    const updateRes = await handleExamOpsEvent(updateEvent);
    expect(updateRes.status).toBe('processed');

    const updatedRef = await prisma.examRef.findUnique({ where: { sourceExamId } });
    expect(updatedRef).toMatchObject({
      sourceExamId,
      title: 'Updated Open Exam Title',
      status: 'OPEN',
    });

    // 3. BullMQ transient failure -> retry -> persists ExamRef cleanly
    const retryExamEvent = buildExamCatalogEvent({
      examCode: `EX-RETRY-${ts}`,
      title: 'Retry Sync Exam',
      status: 'OPEN',
    });

    const queue = new Queue(queueName, { connection: redisConnectionOptions });
    let failFirst = true;
    const worker = createExamOpsEventsWorker({
      queueName,
      concurrency: 1,
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      handler: async (data, deps) => {
        if (failFirst) {
          failFirst = false;
          throw new Error('Transient exam_refs DB failure');
        }
        return handleExamOpsEvent(data, deps);
      },
    });
    await worker.waitUntilReady();

    try {
      await queue.add(EVENT_TYPES.EXAM_CATALOG_UPSERTED, retryExamEvent, {
        jobId: `${retryExamEvent.eventId}__retry`,
        attempts: 3,
        backoff: { type: 'fixed', delay: 150 },
      });

      await vi.waitFor(
        async () => {
          const row = await prisma.examRef.findUnique({
            where: { sourceExamId: retryExamEvent.payload.examId },
          });
          expect(row?.title).toBe('Retry Sync Exam');
        },
        { timeout: 10_000, interval: 100 }
      );
    } finally {
      await worker.close();
      await queue.close();
    }
  }, 20_000);
});
