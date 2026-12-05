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

describe('ApplicationConfirmed consumer (unit)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists ConfirmedApplicationRef and ProcessedEvent atomically for valid events', async () => {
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

    // Duplicate delivery is safely ignored
    const res2 = await handleExamOpsEvent(event, { logger });
    expect(res2.status).toBe('duplicate');
    expect(savedRefs).toHaveLength(1);
  });

  it('rejects malformed payloads and unsupported event versions with UnrecoverableError without touching DB', async () => {
    const txSpy = vi.spyOn(prisma, '$transaction');
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };

    await expect(
      handleExamOpsEvent(
        {
          eventId: crypto.randomUUID(),
          eventType: EVENT_TYPES.APPLICATION_CONFIRMED,
          eventVersion: 2,
          occurredAt: '2026-12-06T00:00:00.000Z',
          aggregateId: 'app-1',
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
          eventType: EVENT_TYPES.APPLICATION_CONFIRMED,
          eventVersion: 1,
          occurredAt: '2026-12-06T00:00:00.000Z',
          aggregateId: 'app-1',
          correlationId: 'corr-1',
          payload: { applicationId: '' },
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

    const event = makeValidConfirmedEvent();
    await expect(handleExamOpsEvent(event, { logger })).rejects.toThrow('DB connection reset');
    expect(EXAM_OPS_EVENTS_CONSUMER_NAME).toBe('exam-operations-service.exam-ops-events');
  });

  it('acknowledges ExamCatalogUpserted.v1 cleanly without creating allocations', async () => {
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const txSpy = vi.spyOn(prisma, '$transaction');

    const examEvent = createEventEnvelope({
      eventType: EVENT_TYPES.EXAM_CATALOG_UPSERTED,
      aggregateId: 'exam-1',
      payload: {
        examId: 'exam-1',
        examCode: 'CCSE-2026',
        title: 'Civil Services Exam',
        status: 'OPEN',
        applicationStartDate: '2026-12-01T00:00:00.000Z',
        applicationEndDate: '2026-12-31T23:59:59.000Z',
        applicationFee: '500.00',
      },
    });

    const outcome = await handleExamOpsEvent(examEvent, { logger });
    expect(outcome.status).toBe('ignored');
    expect(txSpy).not.toHaveBeenCalled();
  });
});
