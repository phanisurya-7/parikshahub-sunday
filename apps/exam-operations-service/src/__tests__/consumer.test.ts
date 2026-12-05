import crypto from 'crypto';
import { UnrecoverableError } from 'bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEventEnvelope, EVENT_TYPES } from '../config/contracts';
import { prisma } from '../config/prisma';
import {
  EXAM_OPS_EVENTS_CONSUMER_NAME,
  handleExamOpsEvent,
} from '../consumers/examOpsEvents.consumer';

function makeValidConfirmedEvent(overrides?: Partial<{ eventId: string; applicationId: string }>) {
  return createEventEnvelope({
    eventId: overrides?.eventId ?? crypto.randomUUID(),
    eventType: EVENT_TYPES.APPLICATION_CONFIRMED,
    aggregateId: overrides?.applicationId ?? crypto.randomUUID(),
    payload: {
      applicationId: overrides?.applicationId ?? crypto.randomUUID(),
      applicationNumber: 'APP-2026-0001',
      candidateId: crypto.randomUUID(),
      examId: crypto.randomUUID(),
      paymentId: crypto.randomUUID(),
      gatewayTransactionId: 'SIM-TXN-1',
      candidateSnapshot: {
        fullName: 'Aarav Sharma',
        dateOfBirth: '1999-05-15',
      },
      confirmedAt: '2026-12-06T00:00:00.000Z',
    },
  });
}

function makeValidExamCatalogEvent(
  overrides?: Partial<{
    eventId: string;
    examId: string;
    examCode: string;
    title: string;
    status: 'DRAFT' | 'OPEN' | 'CLOSED' | 'ARCHIVED';
  }>
) {
  const examId = overrides?.examId ?? crypto.randomUUID();
  return createEventEnvelope({
    eventId: overrides?.eventId ?? crypto.randomUUID(),
    eventType: EVENT_TYPES.EXAM_CATALOG_UPSERTED,
    aggregateId: examId,
    payload: {
      examId,
      examCode: overrides?.examCode ?? 'CCSE-2026',
      title: overrides?.title ?? 'Combined Civil Services Exam',
      status: overrides?.status ?? 'OPEN',
      applicationStartDate: '2026-12-01T00:00:00.000Z',
      applicationEndDate: '2026-12-31T23:59:59.000Z',
      applicationFee: '500.00',
    },
  });
}

describe('Exam Operations Events consumer (unit)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists ConfirmedApplicationRef and ProcessedEvent atomically for ApplicationConfirmed.v1', async () => {
    const processedSet = new Set<string>();
    const savedRefs: any[] = [];
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) => {
      const tx = {
        $queryRaw: vi.fn((_sql: TemplateStringsArray, eventId: string) => {
          if (processedSet.has(eventId)) {
            return Promise.resolve([]);
          }
          processedSet.add(eventId);
          return Promise.resolve([{ event_id: eventId }]);
        }),
        $executeRaw: vi.fn((_sql: TemplateStringsArray, _id: string, appId: string) => {
          savedRefs.push(appId);
          return Promise.resolve(1);
        }),
      };
      return fn(tx);
    }) as any);

    const event = makeValidConfirmedEvent();
    const res1 = await handleExamOpsEvent(event, { logger });
    expect(res1.status).toBe('processed');
    expect(savedRefs).toHaveLength(1);
    expect(logger.log).toHaveBeenCalledWith(expect.stringContaining(`eventId=${event.eventId}`));
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining(`correlationId=${event.correlationId}`)
    );

    const res2 = await handleExamOpsEvent(event, { logger });
    expect(res2.status).toBe('duplicate');
    expect(savedRefs).toHaveLength(1);
  });

  it('creates and updates ExamRef atomically on ExamCatalogUpserted.v1 and ignores duplicate eventIds', async () => {
    const processedSet = new Set<string>();
    const examRefs = new Map<string, { examCode: string; title: string; status: string }>();
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) => {
      const tx = {
        $queryRaw: vi.fn((_sql: TemplateStringsArray, eventId: string) => {
          if (processedSet.has(eventId)) {
            return Promise.resolve([]);
          }
          processedSet.add(eventId);
          return Promise.resolve([{ event_id: eventId }]);
        }),
        $executeRaw: vi.fn(
          (
            _sql: TemplateStringsArray,
            _id: string,
            sourceExamId: string,
            examCode: string,
            title: string,
            status: string
          ) => {
            examRefs.set(sourceExamId, { examCode, title, status });
            return Promise.resolve(1);
          }
        ),
      };
      return fn(tx);
    }) as any);

    const examId = crypto.randomUUID();
    const firstEvent = makeValidExamCatalogEvent({
      examId,
      examCode: 'GATE-2026',
      title: 'GATE Preliminary 2026',
      status: 'DRAFT',
    });

    const createRes = await handleExamOpsEvent(firstEvent, { logger });
    expect(createRes.status).toBe('processed');
    expect(examRefs.get(examId)).toEqual({
      examCode: 'GATE-2026',
      title: 'GATE Preliminary 2026',
      status: 'DRAFT',
    });

    // Duplicate delivery of firstEvent is ignored
    const dupRes = await handleExamOpsEvent(firstEvent, { logger });
    expect(dupRes.status).toBe('duplicate');

    // Updated ExamCatalogUpserted event with new eventId updates existing ExamRef
    const updateEvent = makeValidExamCatalogEvent({
      examId,
      examCode: 'GATE-2026',
      title: 'GATE Final 2026',
      status: 'OPEN',
    });
    const updateRes = await handleExamOpsEvent(updateEvent, { logger });
    expect(updateRes.status).toBe('processed');
    expect(examRefs.get(examId)).toEqual({
      examCode: 'GATE-2026',
      title: 'GATE Final 2026',
      status: 'OPEN',
    });
  });

  it('rejects malformed payloads and unsupported event versions with UnrecoverableError without touching DB', async () => {
    const txSpy = vi.spyOn(prisma, '$transaction');
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };

    await expect(
      handleExamOpsEvent(
        {
          eventId: crypto.randomUUID(),
          eventType: EVENT_TYPES.EXAM_CATALOG_UPSERTED,
          eventVersion: 2,
          occurredAt: '2026-12-06T00:00:00.000Z',
          aggregateId: 'exam-1',
          correlationId: 'corr-1',
          payload: {},
        },
        { logger }
      )
    ).rejects.toBeInstanceOf(UnrecoverableError);

    await expect(
      handleExamOpsEvent(
        {
          eventId: crypto.randomUUID(),
          eventType: EVENT_TYPES.EXAM_CATALOG_UPSERTED,
          eventVersion: 1,
          occurredAt: '2026-12-06T00:00:00.000Z',
          aggregateId: 'exam-1',
          correlationId: 'corr-1',
          payload: { examId: '', status: 'INVALID' },
        },
        { logger }
      )
    ).rejects.toBeInstanceOf(UnrecoverableError);

    expect(txSpy).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('does not swallow transient database errors so BullMQ retries without marking event processed', async () => {
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('DB connection reset'));

    const event = makeValidExamCatalogEvent();
    await expect(handleExamOpsEvent(event, { logger })).rejects.toThrow('DB connection reset');
    expect(EXAM_OPS_EVENTS_CONSUMER_NAME).toBe('exam-operations-service.exam-ops-events');
  });
});
