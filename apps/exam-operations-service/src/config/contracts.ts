/**
 * Re-exports shared domain event envelopes, queue names, and validators
 * from @parikshahub/contracts without duplicating definitions.
 */
export type {
  AdmitCardIssuedV1Event,
  AdmitCardIssuedV1Payload,
  AnswerSheetUploadedV1Event,
  AnswerSheetUploadedV1Payload,
  ApplicationConfirmedV1Event,
  ApplicationConfirmedV1Payload,
  CentreAllocatedV1Event,
  CentreAllocatedV1Payload,
  EventEnvelope,
  EventType,
  ExamCatalogStatus,
  ExamCatalogUpsertedV1Event,
  ExamCatalogUpsertedV1Payload,
  ParikshaHubEvent,
  QueueName,
} from '@parikshahub/contracts';

export {
  createEventEnvelope,
  EVENT_QUEUE_ROUTES,
  EVENT_TYPES,
  QUEUE_NAMES,
  validateDomainEvent,
  validateEventEnvelope,
} from '@parikshahub/contracts';
