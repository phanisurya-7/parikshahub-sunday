# ParikshaHub Event Catalog & Schema Versioning

All domain events use `@parikshahub/contracts` (`packages/contracts`) and travel via PostgreSQL transactional `outbox_events` tables to BullMQ queues and PostgreSQL `processed_events` inboxes.

## Standard Envelope (`EventEnvelope`)
| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `eventId` | `string (UUID)` | Yes | Unique immutable event identifier (`processed_events.event_id`). |
| `eventType` | `EventType` | Yes | Canonical domain event name. |
| `eventVersion` | `number` | Yes | Schema version (`1`, or `2` for `ResultPublished.v2`). |
| `occurredAt` | `string (ISO-8601)` | Yes | Event emission timestamp. |
| `aggregateId` | `string` | Yes | Primary aggregate identifier (`examId`, `applicationId`, `admitCardId`, etc.). |
| `aggregateSequence` | `number` | Optional | Compatible monotonic per-aggregate sequence (`>= 1`) used by consumers to drop stale/out-of-order deliveries safely. |
| `correlationId` | `string` | Yes | End-to-end trace identifier logged across producers, relays, and workers. |
| `payload` | `object` | Yes | Version-specific domain payload. |

---

## Schema Evolution & Compatibility Rules
- **Backward Compatibility:** All `v1` events remain valid across `@parikshahub/contracts`, producers, and consumers.
- **Additive Optional Fields (`v1`):** `ApplicationConfirmed.v1.payload.candidateSnapshot` accepts optional `email` and `phone`; `AdmitCardIssued.v1.payload` accepts optional `admitCardVersion`, `isRegeneration`, `candidateName`, `candidateEmail`, `candidatePhone`, `examCode`, `examTitle`. Legacy producers omitting them still pass `validateDomainEvent`.
- **Major Payload Evolution (`ResultPublished.v1` -> `ResultPublished.v2`):**
  - `ResultPublished` supports both `eventVersion: 1` and `eventVersion: 2`.
  - Unsupported version numbers for any event type (e.g., `AnswerKeyPublished` with `eventVersion: 2`) fail `validateDomainEvent` cleanly and move to DLQ / `UnrecoverableError`.
  - `normalizeResultPublishedEvent(event)` adapts `v1` payloads cleanly into `ResultPublishedV2Payload` defaults so notification consumers process both versions through one code path.

---

## Domain Events Reference

| Event Type | Supported Versions | Producer -> Queue(s) | Key Payload Fields |
| --- | --- | --- | --- |
| `ExamCatalogUpserted` | `v1` | `backend` -> `exam-ops.events`, `result.events` | `examId`, `examCode`, `title`, `status`, dates, `applicationFee` |
| `ApplicationConfirmed` | `v1` | `backend` -> `exam-ops.events`, `result.events` | `applicationId`, `applicationNumber`, `candidateId`, `examId`, `paymentId`, `candidateSnapshot { fullName, dateOfBirth, email?, phone? }` |
| `CentreAllocated` | `v1` | `exam-operations-service` -> `admit-card.jobs` | `allocationId`, `examId`, `applicationId`, `centreId`, `rollNumber`, `seatNumber` |
| `AdmitCardIssued` | `v1` | `exam-operations-service` -> `application.notifications` | `admitCardId`, `examId`, `applicationId`, `candidateId`, `rollNumber`, `s3Bucket`, `s3Key`, `checksumSha256`, optional contact/version metadata |
| `AnswerSheetUploaded` | `v1` | `exam-operations-service` -> `result.events` | `uploadId`, `examId`, `applicationId`, `rollNumber`, `s3Bucket`, `s3Key`, `checksumSha256` |
| `AnswerKeyPublished` | `v1` | `result-service` -> `scoring.jobs` | `answerKeyVersionId`, `examId`, `version`, `isFinal`, `totalQuestions` |
| `AnswerSheetScored` | `v1` | `result-service` -> `result.events` | `scoreId`, `examId`, `applicationId`, `answerKeyVersionId`, `rawScore`, counts |
| `ResultPublished` | `v1`, `v2` | `result-service` -> `application.notifications` | `v1`: `publicationId`, `examId`, `answerKeyVersionId`, `meritListVersion`, `totalCandidates`, `normalised`, `publishedAt`<br>`v2` adds: `publicationVersion`, `examCode?`, `examTitle?`, `scoringAlgorithmVersion`, `normalizationVersion`, `releaseAt`, `isCorrection`, `previousPublicationId`, `correctionReason`, `correctedBy`, `departmentNotificationRequired`, `recipients?` |

### Dead-Letter Queue
- `application.notifications.dlq`: Receives exhausted `NotificationRecord` payloads and malformed unrecoverable notification queue events for inspection and manual replay via `/api/notifications/admin/dead-letters`.
