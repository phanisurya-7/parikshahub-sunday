import crypto from 'crypto';
import {
  ALL_EVENT_TYPES,
  EVENT_TYPES,
  EventEnvelope,
  EventType,
  ExamCatalogStatus,
  ParikshaHubEvent,
  ResultPublishedEvent,
  ResultPublishedV2Payload,
  SUPPORTED_EVENT_VERSIONS,
} from './events';

export type ContractValidationResult<T> =
  | { valid: true; value: T }
  | { valid: false; errors: string[] };

const VALID_EXAM_STATUSES: readonly ExamCatalogStatus[] = ['DRAFT', 'OPEN', 'CLOSED', 'ARCHIVED'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isIsoTimestamp(value: unknown): value is string {
  return isNonEmptyString(value) && !Number.isNaN(Date.parse(value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function requireStrings(
  obj: Record<string, unknown>,
  fields: readonly string[],
  errors: string[]
): void {
  for (const field of fields) {
    if (!isNonEmptyString(obj[field])) {
      errors.push(`payload.${field} must be a non-empty string`);
    }
  }
}

function requireIsoFields(
  obj: Record<string, unknown>,
  fields: readonly string[],
  errors: string[]
): void {
  for (const field of fields) {
    if (!isIsoTimestamp(obj[field])) {
      errors.push(`payload.${field} must be a valid ISO timestamp`);
    }
  }
}

type PayloadValidator = (payload: Record<string, unknown>, errors: string[]) => void;

const PAYLOAD_VALIDATORS_V1: Record<EventType, PayloadValidator> = {
  [EVENT_TYPES.EXAM_CATALOG_UPSERTED]: (payload, errors) => {
    requireStrings(payload, ['examId', 'examCode', 'title', 'applicationFee'], errors);
    requireIsoFields(payload, ['applicationStartDate', 'applicationEndDate'], errors);
    if (!VALID_EXAM_STATUSES.includes(payload.status as ExamCatalogStatus)) {
      errors.push(`payload.status must be one of: ${VALID_EXAM_STATUSES.join(', ')}`);
    }
  },
  [EVENT_TYPES.APPLICATION_CONFIRMED]: (payload, errors) => {
    requireStrings(payload, ['applicationId', 'applicationNumber', 'candidateId', 'examId', 'paymentId'], errors);
    requireIsoFields(payload, ['confirmedAt'], errors);
    if (
      payload.gatewayTransactionId !== null &&
      !isNonEmptyString(payload.gatewayTransactionId)
    ) {
      errors.push('payload.gatewayTransactionId must be a non-empty string or null');
    }
    if (!isRecord(payload.candidateSnapshot)) {
      errors.push('payload.candidateSnapshot must be an object');
    } else {
      if (!isNonEmptyString(payload.candidateSnapshot.fullName)) {
        errors.push('payload.candidateSnapshot.fullName must be a non-empty string');
      }
      if (!isIsoTimestamp(payload.candidateSnapshot.dateOfBirth)) {
        errors.push('payload.candidateSnapshot.dateOfBirth must be a valid ISO date');
      }
      if (
        payload.candidateSnapshot.email !== undefined &&
        !isNonEmptyString(payload.candidateSnapshot.email)
      ) {
        errors.push('payload.candidateSnapshot.email must be a non-empty string when provided');
      }
      if (
        payload.candidateSnapshot.phone !== undefined &&
        !isNonEmptyString(payload.candidateSnapshot.phone)
      ) {
        errors.push('payload.candidateSnapshot.phone must be a non-empty string when provided');
      }
    }
  },
  [EVENT_TYPES.CENTRE_ALLOCATED]: (payload, errors) => {
    requireStrings(
      payload,
      ['allocationId', 'examId', 'applicationId', 'candidateId', 'centreId', 'centreCode', 'rollNumber', 'seatNumber'],
      errors
    );
    requireIsoFields(payload, ['allocatedAt'], errors);
  },
  [EVENT_TYPES.ADMIT_CARD_ISSUED]: (payload, errors) => {
    requireStrings(
      payload,
      ['admitCardId', 'examId', 'applicationId', 'candidateId', 'centreId', 'rollNumber', 's3Bucket', 's3Key', 'checksumSha256'],
      errors
    );
    requireIsoFields(payload, ['issuedAt'], errors);
  },
  [EVENT_TYPES.ANSWER_SHEET_UPLOADED]: (payload, errors) => {
    requireStrings(
      payload,
      ['uploadId', 'examId', 'applicationId', 'rollNumber', 's3Bucket', 's3Key', 'checksumSha256'],
      errors
    );
    requireIsoFields(payload, ['uploadedAt'], errors);
  },
  [EVENT_TYPES.ANSWER_KEY_PUBLISHED]: (payload, errors) => {
    requireStrings(payload, ['answerKeyVersionId', 'examId'], errors);
    requireIsoFields(payload, ['publishedAt'], errors);
    if (!isNonNegativeInt(payload.version) || payload.version < 1) {
      errors.push('payload.version must be an integer >= 1');
    }
    if (typeof payload.isFinal !== 'boolean') {
      errors.push('payload.isFinal must be a boolean');
    }
    if (!isNonNegativeInt(payload.totalQuestions)) {
      errors.push('payload.totalQuestions must be a non-negative integer');
    }
  },
  [EVENT_TYPES.ANSWER_SHEET_SCORED]: (payload, errors) => {
    requireStrings(payload, ['scoreId', 'examId', 'applicationId', 'answerKeyVersionId'], errors);
    requireIsoFields(payload, ['scoredAt'], errors);
    if (!isFiniteNumber(payload.rawScore)) {
      errors.push('payload.rawScore must be a finite number');
    }
    for (const field of ['correctCount', 'incorrectCount', 'unattemptedCount']) {
      if (!isNonNegativeInt(payload[field])) {
        errors.push(`payload.${field} must be a non-negative integer`);
      }
    }
  },
  [EVENT_TYPES.RESULT_PUBLISHED]: (payload, errors) => {
    requireStrings(payload, ['publicationId', 'examId', 'answerKeyVersionId'], errors);
    requireIsoFields(payload, ['publishedAt'], errors);
    if (!isNonNegativeInt(payload.meritListVersion) || payload.meritListVersion < 1) {
      errors.push('payload.meritListVersion must be an integer >= 1');
    }
    if (!isNonNegativeInt(payload.totalCandidates)) {
      errors.push('payload.totalCandidates must be a non-negative integer');
    }
    if (typeof payload.normalised !== 'boolean') {
      errors.push('payload.normalised must be a boolean');
    }
  },
};

/**
 * Validates both v1 and v2 ResultPublished payloads.
 */
function validateResultPublishedV2(payload: Record<string, unknown>, errors: string[]): void {
  PAYLOAD_VALIDATORS_V1[EVENT_TYPES.RESULT_PUBLISHED](payload, errors);
  requireStrings(payload, ['scoringAlgorithmVersion', 'normalizationVersion'], errors);
  requireIsoFields(payload, ['releaseAt'], errors);
  if (!isNonNegativeInt(payload.publicationVersion) || (payload.publicationVersion as number) < 1) {
    errors.push('payload.publicationVersion must be an integer >= 1');
  }
  if (typeof payload.isCorrection !== 'boolean') {
    errors.push('payload.isCorrection must be a boolean');
  }
  if (typeof payload.departmentNotificationRequired !== 'boolean') {
    errors.push('payload.departmentNotificationRequired must be a boolean');
  }
  if (payload.previousPublicationId !== null && !isNonEmptyString(payload.previousPublicationId)) {
    errors.push('payload.previousPublicationId must be a non-empty string or null');
  }
  if (payload.correctionReason !== null && !isNonEmptyString(payload.correctionReason)) {
    errors.push('payload.correctionReason must be a non-empty string or null');
  }
  if (payload.correctedBy !== null && !isNonEmptyString(payload.correctedBy)) {
    errors.push('payload.correctedBy must be a non-empty string or null');
  }
}

/**
 * Validates the common versioned envelope metadata shared by all ParikshaHub events.
 */
export function validateEventEnvelope(
  input: unknown
): ContractValidationResult<EventEnvelope<EventType, Record<string, unknown>, number>> {
  if (!isRecord(input)) {
    return { valid: false, errors: ['Event must be a JSON object'] };
  }

  const errors: string[] = [];

  if (!isNonEmptyString(input.eventId)) {
    errors.push('eventId must be a non-empty string');
  }
  if (!ALL_EVENT_TYPES.includes(input.eventType as EventType)) {
    errors.push(`eventType must be one of: ${ALL_EVENT_TYPES.join(', ')}`);
  } else {
    const allowedVersions = SUPPORTED_EVENT_VERSIONS[input.eventType as EventType];
    if (
      typeof input.eventVersion !== 'number' ||
      !allowedVersions.includes(input.eventVersion)
    ) {
      errors.push(
        `eventVersion ${String(input.eventVersion)} is not supported for ${String(input.eventType)} (supported: ${allowedVersions.join(', ')})`
      );
    }
  }
  if (!isIsoTimestamp(input.occurredAt)) {
    errors.push('occurredAt must be a valid ISO-8601 timestamp');
  }
  if (!isNonEmptyString(input.aggregateId)) {
    errors.push('aggregateId must be a non-empty string');
  }
  if (
    input.aggregateSequence !== undefined &&
    (!isNonNegativeInt(input.aggregateSequence) || input.aggregateSequence < 1)
  ) {
    errors.push('aggregateSequence must be an integer >= 1 when provided');
  }
  if (!isNonEmptyString(input.correlationId)) {
    errors.push('correlationId must be a non-empty string');
  }
  if (!isRecord(input.payload)) {
    errors.push('payload must be an object');
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    value: input as unknown as EventEnvelope<EventType, Record<string, unknown>, number>,
  };
}

/**
 * Validates both envelope fields and the event-version-specific payload schema.
 */
export function validateDomainEvent(input: unknown): ContractValidationResult<ParikshaHubEvent> {
  const envelopeResult = validateEventEnvelope(input);
  if (!envelopeResult.valid) {
    return envelopeResult;
  }

  const errors: string[] = [];
  const { eventType, eventVersion, payload } = envelopeResult.value;
  if (eventType === EVENT_TYPES.RESULT_PUBLISHED && eventVersion === 2) {
    validateResultPublishedV2(payload, errors);
  } else {
    const validator = PAYLOAD_VALIDATORS_V1[eventType];
    validator(payload, errors);
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    value: envelopeResult.value as unknown as ParikshaHubEvent,
  };
}

/**
 * Normalizes both ResultPublished.v1 and ResultPublished.v2 envelopes into a
 * unified canonical representation so downstream consumers handle v1 & v2 uniformly.
 */
export function normalizeResultPublishedEvent(
  event: ResultPublishedEvent
): ResultPublishedV2Payload {
  if (event.eventVersion === 2) {
    return event.payload;
  }

  return {
    ...event.payload,
    publicationVersion: event.payload.meritListVersion,
    scoringAlgorithmVersion: 'v1',
    normalizationVersion: 'v1',
    releaseAt: event.payload.publishedAt,
    isCorrection: false,
    previousPublicationId: null,
    correctionReason: null,
    correctedBy: null,
    departmentNotificationRequired: false,
  };
}

/**
 * Constructs a versioned event envelope with defaults for eventVersion (1),
 * eventId, and occurredAt.
 */
export function createEventEnvelope<
  TType extends EventType,
  TPayload,
  TVersion extends number = 1,
>(params: {
  eventType: TType;
  aggregateId: string;
  correlationId?: string;
  payload: TPayload;
  eventVersion?: TVersion;
  aggregateSequence?: number;
  eventId?: string;
  occurredAt?: string;
}): EventEnvelope<TType, TPayload, TVersion> {
  const eventId = params.eventId ?? crypto.randomUUID();
  return {
    eventId,
    eventType: params.eventType,
    eventVersion: (params.eventVersion ?? 1) as TVersion,
    occurredAt: params.occurredAt ?? new Date().toISOString(),
    aggregateId: params.aggregateId,
    ...(params.aggregateSequence !== undefined
      ? { aggregateSequence: params.aggregateSequence }
      : {}),
    correlationId: params.correlationId ?? eventId,
    payload: params.payload,
  };
}
