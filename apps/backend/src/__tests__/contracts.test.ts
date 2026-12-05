import { describe, expect, it } from 'vitest';
import {
  createEventEnvelope,
  EVENT_QUEUE_ROUTES,
  EVENT_TYPES,
  QUEUE_NAMES,
  validateDomainEvent,
} from '../config/contracts';

describe('Shared @parikshahub/contracts integration', () => {
  it('imports event constants, queue names, and validates ApplicationConfirmed.v1', () => {
    const event = createEventEnvelope({
      eventType: EVENT_TYPES.APPLICATION_CONFIRMED,
      aggregateId: 'app-123',
      payload: {
        applicationId: 'app-123',
        applicationNumber: 'APP-2026-0001',
        candidateId: 'cand-123',
        examId: 'exam-123',
        paymentId: 'pay-123',
        gatewayTransactionId: 'SIM-TXN-123',
        candidateSnapshot: {
          fullName: 'Aarav Sharma',
          dateOfBirth: '1999-05-15',
        },
        confirmedAt: '2026-12-06T00:00:00.000Z',
      },
    });

    expect(EVENT_QUEUE_ROUTES[EVENT_TYPES.APPLICATION_CONFIRMED]).toEqual([
      QUEUE_NAMES.EXAM_OPS_EVENTS,
      QUEUE_NAMES.RESULT_EVENTS,
    ]);
    const validation = validateDomainEvent(event);
    expect(validation.valid).toBe(true);
  });
});
