import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_EVENT_TYPES,
  ALL_QUEUE_NAMES,
  createEventEnvelope,
  EVENT_QUEUE_ROUTES,
  EVENT_TYPES,
  normalizeResultPublishedEvent,
  QUEUE_NAMES,
  ResultPublishedV1Event,
  ResultPublishedV2Event,
  validateDomainEvent,
} from '../index';

test('defines all 8 event types and canonical BullMQ queue names', () => {
  assert.equal(ALL_EVENT_TYPES.length, 8);
  assert.ok(ALL_QUEUE_NAMES.includes(QUEUE_NAMES.EXAM_OPS_EVENTS));
  assert.ok(ALL_QUEUE_NAMES.includes(QUEUE_NAMES.RESULT_EVENTS));
  assert.ok(ALL_QUEUE_NAMES.includes(QUEUE_NAMES.ADMIT_CARD_JOBS));
  assert.ok(ALL_QUEUE_NAMES.includes(QUEUE_NAMES.SCORING_JOBS));

  for (const eventType of ALL_EVENT_TYPES) {
    assert.ok(EVENT_QUEUE_ROUTES[eventType].length >= 1);
  }
});

test('validates valid v1 domain event envelopes for all 8 events', () => {
  const now = '2026-12-06T00:00:00.000Z';
  const samples = [
    createEventEnvelope({
      eventType: EVENT_TYPES.EXAM_CATALOG_UPSERTED,
      aggregateId: 'exam-1',
      payload: {
        examId: 'exam-1',
        examCode: 'CCSE-2026',
        title: 'Combined Civil Services Exam',
        status: 'OPEN',
        applicationStartDate: now,
        applicationEndDate: '2026-12-31T23:59:59.000Z',
        applicationFee: '500.00',
      },
    }),
    createEventEnvelope({
      eventType: EVENT_TYPES.APPLICATION_CONFIRMED,
      aggregateId: 'app-1',
      payload: {
        applicationId: 'app-1',
        applicationNumber: 'APP-2026-0001',
        candidateId: 'cand-1',
        examId: 'exam-1',
        paymentId: 'pay-1',
        gatewayTransactionId: 'SIM-TXN-1',
        candidateSnapshot: { fullName: 'Aarav Sharma', dateOfBirth: '1999-05-15' },
        confirmedAt: now,
      },
    }),
    createEventEnvelope({
      eventType: EVENT_TYPES.CENTRE_ALLOCATED,
      aggregateId: 'alloc-1',
      payload: {
        allocationId: 'alloc-1',
        examId: 'exam-1',
        applicationId: 'app-1',
        candidateId: 'cand-1',
        centreId: 'cen-1',
        centreCode: 'DEL-01',
        rollNumber: 'CCSE26-0001',
        seatNumber: 'A-101',
        allocatedAt: now,
      },
    }),
    createEventEnvelope({
      eventType: EVENT_TYPES.ADMIT_CARD_ISSUED,
      aggregateId: 'ac-1',
      payload: {
        admitCardId: 'ac-1',
        examId: 'exam-1',
        applicationId: 'app-1',
        candidateId: 'cand-1',
        centreId: 'cen-1',
        rollNumber: 'CCSE26-0001',
        s3Bucket: 'parikshahub-uploads',
        s3Key: 'admit-cards/exam-1/app-1.pdf',
        checksumSha256: 'abc123',
        issuedAt: now,
      },
    }),
    createEventEnvelope({
      eventType: EVENT_TYPES.ANSWER_SHEET_UPLOADED,
      aggregateId: 'up-1',
      payload: {
        uploadId: 'up-1',
        examId: 'exam-1',
        applicationId: 'app-1',
        rollNumber: 'CCSE26-0001',
        s3Bucket: 'parikshahub-uploads',
        s3Key: 'answer-sheets/exam-1/app-1.pdf',
        checksumSha256: 'def456',
        uploadedAt: now,
      },
    }),
    createEventEnvelope({
      eventType: EVENT_TYPES.ANSWER_KEY_PUBLISHED,
      aggregateId: 'ak-1',
      payload: {
        answerKeyVersionId: 'ak-1',
        examId: 'exam-1',
        version: 1,
        isFinal: false,
        totalQuestions: 100,
        publishedAt: now,
      },
    }),
    createEventEnvelope({
      eventType: EVENT_TYPES.ANSWER_SHEET_SCORED,
      aggregateId: 'score-1',
      payload: {
        scoreId: 'score-1',
        examId: 'exam-1',
        applicationId: 'app-1',
        answerKeyVersionId: 'ak-1',
        rawScore: 142.5,
        correctCount: 75,
        incorrectCount: 15,
        unattemptedCount: 10,
        scoredAt: now,
      },
    }),
    createEventEnvelope({
      eventType: EVENT_TYPES.RESULT_PUBLISHED,
      aggregateId: 'res-1',
      payload: {
        publicationId: 'res-1',
        examId: 'exam-1',
        answerKeyVersionId: 'ak-1',
        meritListVersion: 1,
        totalCandidates: 250,
        normalised: true,
        publishedAt: now,
      },
    }),
  ];

  for (const event of samples) {
    const result = validateDomainEvent(event);
    assert.equal(result.valid, true, `Expected ${event.eventType} to validate`);
  }
});

test('rejects invalid envelope version or missing payload fields', () => {
  const invalid = validateDomainEvent({
    eventId: '',
    eventType: EVENT_TYPES.ANSWER_KEY_PUBLISHED,
    eventVersion: 2,
    occurredAt: 'not-a-date',
    aggregateId: 'ak-1',
    correlationId: 'corr-1',
    payload: {},
  });

  assert.equal(invalid.valid, false);
  if (!invalid.valid) {
    assert.ok(invalid.errors.length >= 3);
  }
});

test('supports ResultPublished.v2 alongside backward-compatible v1 normalization and aggregateSequence', () => {
  const now = '2026-12-06T10:00:00.000Z';
  const v1Event = createEventEnvelope({
    eventType: EVENT_TYPES.RESULT_PUBLISHED,
    aggregateId: 'exam-1',
    payload: {
      publicationId: 'pub-1',
      examId: 'exam-1',
      answerKeyVersionId: 'ak-1',
      meritListVersion: 1,
      totalCandidates: 10,
      normalised: false,
      publishedAt: now,
    },
  }) as ResultPublishedV1Event;

  const v2Event = createEventEnvelope({
    eventType: EVENT_TYPES.RESULT_PUBLISHED,
    eventVersion: 2,
    aggregateId: 'exam-1',
    aggregateSequence: 2,
    payload: {
      publicationId: 'pub-2',
      examId: 'exam-1',
      answerKeyVersionId: 'ak-2',
      meritListVersion: 2,
      publicationVersion: 2,
      totalCandidates: 10,
      normalised: true,
      scoringAlgorithmVersion: 'v1',
      normalizationVersion: 'v1',
      releaseAt: now,
      publishedAt: now,
      isCorrection: true,
      previousPublicationId: 'pub-1',
      correctionReason: 'Corrected after accepted Q2 objection',
      correctedBy: 'controller-1',
      departmentNotificationRequired: true,
    },
  }) as ResultPublishedV2Event;

  assert.equal(validateDomainEvent(v1Event).valid, true);
  assert.equal(validateDomainEvent(v2Event).valid, true);

  const normalizedV1 = normalizeResultPublishedEvent(v1Event);
  const normalizedV2 = normalizeResultPublishedEvent(v2Event);
  assert.equal(normalizedV1.publicationVersion, 1);
  assert.equal(normalizedV1.isCorrection, false);
  assert.equal(normalizedV2.publicationVersion, 2);
  assert.equal(normalizedV2.isCorrection, true);
  assert.equal(normalizedV2.departmentNotificationRequired, true);
});
