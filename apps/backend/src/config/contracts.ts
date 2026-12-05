/**
 * Re-exports shared domain event envelopes, queue names, and validators
 * from the workspace @parikshahub/contracts package.
 */
export type {
  AdmitCardIssuedV1Event,
  AdmitCardIssuedV1Payload,
  AnswerKeyPublishedV1Event,
  AnswerKeyPublishedV1Payload,
  AnswerSheetScoredV1Event,
  AnswerSheetScoredV1Payload,
  AnswerSheetUploadedV1Event,
  AnswerSheetUploadedV1Payload,
  ApplicationConfirmedV1Event,
  ApplicationConfirmedV1Payload,
  CentreAllocatedV1Event,
  CentreAllocatedV1Payload,
  ContractValidationResult,
  EventEnvelope,
  EventType,
  ExamCatalogStatus,
  ExamCatalogUpsertedV1Event,
  ExamCatalogUpsertedV1Payload,
  ParikshaHubEvent,
  QueueName,
  ResultPublishedV1Event,
  ResultPublishedV1Payload,
} from '@parikshahub/contracts';

export {
  ALL_EVENT_TYPES,
  ALL_QUEUE_NAMES,
  createEventEnvelope,
  EVENT_QUEUE_ROUTES,
  EVENT_TYPES,
  QUEUE_NAMES,
  validateDomainEvent,
  validateEventEnvelope,
  VERSIONED_EVENT_NAMES,
} from '@parikshahub/contracts';
