import { QUEUE_NAMES, QueueName } from './queues';

/**
 * Supported domain event type identifiers.
 */
export const EVENT_TYPES = {
  EXAM_CATALOG_UPSERTED: 'ExamCatalogUpserted',
  APPLICATION_CONFIRMED: 'ApplicationConfirmed',
  CENTRE_ALLOCATED: 'CentreAllocated',
  ADMIT_CARD_ISSUED: 'AdmitCardIssued',
  ANSWER_SHEET_UPLOADED: 'AnswerSheetUploaded',
  ANSWER_KEY_PUBLISHED: 'AnswerKeyPublished',
  ANSWER_SHEET_SCORED: 'AnswerSheetScored',
  RESULT_PUBLISHED: 'ResultPublished',
} as const;

export type EventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES];

export const ALL_EVENT_TYPES: readonly EventType[] = Object.values(EVENT_TYPES);

/**
 * Versioned event names for documentation, logging, and schema routing.
 */
export const VERSIONED_EVENT_NAMES = {
  EXAM_CATALOG_UPSERTED_V1: 'ExamCatalogUpserted.v1',
  APPLICATION_CONFIRMED_V1: 'ApplicationConfirmed.v1',
  CENTRE_ALLOCATED_V1: 'CentreAllocated.v1',
  ADMIT_CARD_ISSUED_V1: 'AdmitCardIssued.v1',
  ANSWER_SHEET_UPLOADED_V1: 'AnswerSheetUploaded.v1',
  ANSWER_KEY_PUBLISHED_V1: 'AnswerKeyPublished.v1',
  ANSWER_SHEET_SCORED_V1: 'AnswerSheetScored.v1',
  RESULT_PUBLISHED_V1: 'ResultPublished.v1',
  RESULT_PUBLISHED_V2: 'ResultPublished.v2',
} as const;

export const SUPPORTED_EVENT_VERSIONS: Record<EventType, readonly number[]> = {
  [EVENT_TYPES.EXAM_CATALOG_UPSERTED]: [1],
  [EVENT_TYPES.APPLICATION_CONFIRMED]: [1],
  [EVENT_TYPES.CENTRE_ALLOCATED]: [1],
  [EVENT_TYPES.ADMIT_CARD_ISSUED]: [1],
  [EVENT_TYPES.ANSWER_SHEET_UPLOADED]: [1],
  [EVENT_TYPES.ANSWER_KEY_PUBLISHED]: [1],
  [EVENT_TYPES.ANSWER_SHEET_SCORED]: [1],
  [EVENT_TYPES.RESULT_PUBLISHED]: [1, 2],
};

export type ExamCatalogStatus = 'DRAFT' | 'OPEN' | 'CLOSED' | 'ARCHIVED';

/**
 * Generic versioned event envelope persisted in the transactional outbox
 * and dispatched over BullMQ queues.
 *
 * `aggregateSequence` is an optional monotonic per-aggregate sequence/version
 * introduced compatibly for late/out-of-order protection without breaking v1 producers.
 */
export interface EventEnvelope<
  TType extends EventType = EventType,
  TPayload = unknown,
  TVersion extends number = 1,
> {
  eventId: string;
  eventType: TType;
  eventVersion: TVersion;
  occurredAt: string;
  aggregateId: string;
  aggregateSequence?: number;
  correlationId: string;
  payload: TPayload;
}

/**
 * 1. ExamCatalogUpserted.v1
 * Emitted by Application Service when an exam catalog entry is created or updated.
 */
export interface ExamCatalogUpsertedV1Payload {
  examId: string;
  examCode: string;
  title: string;
  status: ExamCatalogStatus;
  applicationStartDate: string;
  applicationEndDate: string;
  applicationFee: string;
}

/**
 * 2. ApplicationConfirmed.v1
 * Emitted atomically when candidate fee payment succeeds and application transitions to CONFIRMED.
 */
export interface ApplicationConfirmedV1Payload {
  applicationId: string;
  applicationNumber: string;
  candidateId: string;
  examId: string;
  paymentId: string;
  gatewayTransactionId: string | null;
  candidateSnapshot: {
    fullName: string;
    dateOfBirth: string;
    email?: string;
    phone?: string;
  };
  confirmedAt: string;
}

/**
 * 3. CentreAllocated.v1
 * Emitted by Exam Operations Service once deterministic centre and seat allocation finishes.
 */
export interface CentreAllocatedV1Payload {
  allocationId: string;
  examId: string;
  applicationId: string;
  candidateId: string;
  centreId: string;
  centreCode: string;
  rollNumber: string;
  seatNumber: string;
  allocatedAt: string;
}

/**
 * 4. AdmitCardIssued.v1
 * Emitted by the Admit Card Worker once the admit card PDF is stored in Silo.
 */
export interface AdmitCardIssuedV1Payload {
  admitCardId: string;
  examId: string;
  applicationId: string;
  candidateId: string;
  centreId: string;
  rollNumber: string;
  s3Bucket: string;
  s3Key: string;
  checksumSha256: string;
  issuedAt: string;
  admitCardVersion?: number;
  isRegeneration?: boolean;
  candidateName?: string;
  candidateEmail?: string;
  candidatePhone?: string;
  examCode?: string;
  examTitle?: string;
}

/**
 * 5. AnswerSheetUploaded.v1
 * Emitted by Exam Operations Service when a scanned answer sheet is stored in Silo.
 */
export interface AnswerSheetUploadedV1Payload {
  uploadId: string;
  examId: string;
  applicationId: string;
  rollNumber: string;
  s3Bucket: string;
  s3Key: string;
  checksumSha256: string;
  uploadedAt: string;
}

/**
 * 6. AnswerKeyPublished.v1
 * Emitted by Result Service when an immutable answer-key version is published or revised.
 */
export interface AnswerKeyPublishedV1Payload {
  answerKeyVersionId: string;
  examId: string;
  version: number;
  isFinal: boolean;
  totalQuestions: number;
  publishedAt: string;
}

/**
 * 7. AnswerSheetScored.v1
 * Emitted by the Scoring Worker once a candidate answer sheet is evaluated against an answer-key version.
 */
export interface AnswerSheetScoredV1Payload {
  scoreId: string;
  examId: string;
  applicationId: string;
  answerKeyVersionId: string;
  rawScore: number;
  correctCount: number;
  incorrectCount: number;
  unattemptedCount: number;
  scoredAt: string;
}

export interface ResultPublishedRecipientSnapshot {
  applicationId: string;
  applicationNumber: string;
  candidateId: string;
  candidateName: string;
  email?: string;
  phone?: string;
  rollNumber: string;
  rank: number;
  rawScore: number;
  normalizedScore: number;
}

/**
 * 8a. ResultPublished.v1
 * Emitted by Result Service when normalised scores and merit list for an exam are finalised.
 */
export interface ResultPublishedV1Payload {
  publicationId: string;
  examId: string;
  answerKeyVersionId: string;
  meritListVersion: number;
  totalCandidates: number;
  normalised: boolean;
  publishedAt: string;
}

/**
 * 8b. ResultPublished.v2
 * Evolved publication & controlled correction schema carrying traceability versions,
 * correction audit fields, department notification trigger, and recipient contact snapshots.
 */
export interface ResultPublishedV2Payload extends ResultPublishedV1Payload {
  publicationVersion: number;
  examCode?: string;
  examTitle?: string;
  scoringAlgorithmVersion: string;
  normalizationVersion: string;
  releaseAt: string;
  isCorrection: boolean;
  previousPublicationId: string | null;
  correctionReason: string | null;
  correctedBy: string | null;
  departmentNotificationRequired: boolean;
  recipients?: ResultPublishedRecipientSnapshot[];
}

export type ExamCatalogUpsertedV1Event = EventEnvelope<
  typeof EVENT_TYPES.EXAM_CATALOG_UPSERTED,
  ExamCatalogUpsertedV1Payload,
  1
>;
export type ApplicationConfirmedV1Event = EventEnvelope<
  typeof EVENT_TYPES.APPLICATION_CONFIRMED,
  ApplicationConfirmedV1Payload,
  1
>;
export type CentreAllocatedV1Event = EventEnvelope<
  typeof EVENT_TYPES.CENTRE_ALLOCATED,
  CentreAllocatedV1Payload,
  1
>;
export type AdmitCardIssuedV1Event = EventEnvelope<
  typeof EVENT_TYPES.ADMIT_CARD_ISSUED,
  AdmitCardIssuedV1Payload,
  1
>;
export type AnswerSheetUploadedV1Event = EventEnvelope<
  typeof EVENT_TYPES.ANSWER_SHEET_UPLOADED,
  AnswerSheetUploadedV1Payload,
  1
>;
export type AnswerKeyPublishedV1Event = EventEnvelope<
  typeof EVENT_TYPES.ANSWER_KEY_PUBLISHED,
  AnswerKeyPublishedV1Payload,
  1
>;
export type AnswerSheetScoredV1Event = EventEnvelope<
  typeof EVENT_TYPES.ANSWER_SHEET_SCORED,
  AnswerSheetScoredV1Payload,
  1
>;
export type ResultPublishedV1Event = EventEnvelope<
  typeof EVENT_TYPES.RESULT_PUBLISHED,
  ResultPublishedV1Payload,
  1
>;
export type ResultPublishedV2Event = EventEnvelope<
  typeof EVENT_TYPES.RESULT_PUBLISHED,
  ResultPublishedV2Payload,
  2
>;
export type ResultPublishedEvent = ResultPublishedV1Event | ResultPublishedV2Event;

export type ParikshaHubEvent =
  | ExamCatalogUpsertedV1Event
  | ApplicationConfirmedV1Event
  | CentreAllocatedV1Event
  | AdmitCardIssuedV1Event
  | AnswerSheetUploadedV1Event
  | AnswerKeyPublishedV1Event
  | AnswerSheetScoredV1Event
  | ResultPublishedV1Event
  | ResultPublishedV2Event;

/**
 * Target BullMQ fan-out queues for each domain event type.
 */
export const EVENT_QUEUE_ROUTES: Record<EventType, readonly QueueName[]> = {
  [EVENT_TYPES.EXAM_CATALOG_UPSERTED]: [QUEUE_NAMES.EXAM_OPS_EVENTS, QUEUE_NAMES.RESULT_EVENTS],
  [EVENT_TYPES.APPLICATION_CONFIRMED]: [QUEUE_NAMES.EXAM_OPS_EVENTS, QUEUE_NAMES.RESULT_EVENTS],
  [EVENT_TYPES.CENTRE_ALLOCATED]: [QUEUE_NAMES.ADMIT_CARD_JOBS],
  [EVENT_TYPES.ADMIT_CARD_ISSUED]: [QUEUE_NAMES.APPLICATION_NOTIFICATIONS],
  [EVENT_TYPES.ANSWER_SHEET_UPLOADED]: [QUEUE_NAMES.RESULT_EVENTS],
  [EVENT_TYPES.ANSWER_KEY_PUBLISHED]: [QUEUE_NAMES.SCORING_JOBS],
  [EVENT_TYPES.ANSWER_SHEET_SCORED]: [QUEUE_NAMES.RESULT_EVENTS],
  [EVENT_TYPES.RESULT_PUBLISHED]: [QUEUE_NAMES.APPLICATION_NOTIFICATIONS],
};
