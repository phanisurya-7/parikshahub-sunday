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
| `aggregateSequence` | `number` | Optional | Compatible monotonic per-aggregate sequence (`>= 1`) used by Notification consumer (`aggregate_sequence_states`) to ignore stale/out-of-order deliveries safely. |
| `correlationId` | `string` | Yes | End-to-end trace identifier logged across producers, relays, and workers. |
| `payload` | `object` | Yes | Version-specific domain payload. |

---

## Schema Evolution & Compatibility Rules
- **Backward Compatibility:** All `v1` events remain valid across `@parikshahub/contracts`, producers, and consumers.
- **Additive Optional Fields (`v1`):** `ApplicationConfirmed.v1.payload.candidateSnapshot` accepts optional `email` and `phone`; `AdmitCardIssued.v1.payload` accepts optional `admitCardVersion`, `isRegeneration`, `candidateName`, `candidateEmail`, `candidatePhone`, `examCode`, `examTitle`. Legacy producers omitting them still pass `validateDomainEvent`.
- **Major Payload Evolution (`ResultPublished.v1` -> `ResultPublished.v2`):**
  - `ResultPublished` supports both `eventVersion: 1` and `eventVersion: 2`.
  - Unsupported version numbers for any event type (e.g., `AnswerKeyPublished` with `eventVersion: 2`) fail `validateDomainEvent` cleanly and move to DLQ / `UnrecoverableError`.
  - `normalizeResultPublishedEvent(event)` adapts `v1` payloads cleanly into `ResultPublishedV2Payload` defaults so downstream consumers process both versions through one unified code path.

---

## Complete Event Catalog

| Event Type | Version(s) | Producer Service | Queue(s) | Consumer Service(s) | Payload Purpose & Idempotency Behavior | Compatibility Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `ExamCatalogUpserted` | `v1` | Application Service (`backend`) | `exam-ops.events`, `result.events` | Exam Operations Service, Result Service | Synchronizes `ExamRef` catalog projections across isolated DBs; deduplicated atomically via `(event_id, consumer_name)` in `processed_events` (`ON CONFLICT DO NOTHING RETURNING event_id`). | Legacy v1 schema unchanged. |
| `ApplicationConfirmed` | `v1` | Application Service (`backend`) | `exam-ops.events`, `result.events` | Exam Operations Service, Result Service | Emitted atomically when fee payment confirms application; projects `ConfirmedApplicationRef`; deduplicated via `processed_events` + `ON CONFLICT (application_id)`. | Optional `email` and `phone` added compatibly to `candidateSnapshot`. |
| `CentreAllocated` | `v1` | Exam Operations Service (`contracts` route) | `admit-card.jobs` | Exam Operations Admit-Card Worker | Carries seat/roll allocation context (`centreId`, `seatNumber`, `rollNumber`). Admit-card worker enforces unique BullMQ `jobId` + `AdmitCard` DB constraints. | Current admit-card bulk/regen flow uses dedicated `GenerateAdmitCard` jobs alongside contract validation support. |
| `AdmitCardIssued` | `v1` | Exam Operations Admit-Card Worker | `application.notifications` | Notification Service | Emitted atomically with `AdmitCard` persistence (`aggregateSequence: version`); triggers SMS/Email fallback notice deduplicated by `processed_events` and `notifications.dedup_key`. | Optional contact & version fields backward compatible with v1 consumers. |
| `AnswerSheetUploaded` | `v1` | Exam Operations Service (`exam_ops_db` Outbox Relay) | `result.events` | Result Service Events Consumer | Persists `AnswerSheetRef` (`s3Bucket`, `s3Key`, `checksumSha256`) and auto-enqueues scoring when a published key exists; deduplicated via `processed_events`. | Quarantine rejects corrupt uploads before event creation. |
| `AnswerKeyPublished` | `v1` | Result Service (`result_db` Outbox Relay) | `scoring.jobs` | Result Service Scoring Worker | Triggers exam-wide scoring/rescoring fan-out (`SCORE_ANSWER_SHEET`); deduplicated via `processed_events` (`scoring-jobs.key-fanout`) and deterministic `bullmqJobId`. | `v2` intentionally unsupported (`validateDomainEvent` rejects). |
| `AnswerSheetScored` | `v1` | Result Service Scoring Worker (`result_db` Outbox Relay) | `result.events` | Result Service Events Consumer | Emits deterministic score audit event (`rawScore`, counts, `answerKeyVersionId`); recorded in `processed_events`. | Emitted only for `SCORED` outcomes (`MANUAL_REVIEW_REQUIRED` held for review). |
| `ResultPublished` | `v1`, `v2` | Result Service (`result_db` Outbox Relay) | `application.notifications` | Notification Service | `v1`: basic publication summary.<br>`v2`: carries `publicationVersion`, `aggregateSequence`, `isCorrection`, `correctionReason`, `departmentNotificationRequired`, and `recipients` snapshot. Deduplicated via `processed_events`, `aggregate_sequence_states`, and unique `dedup_key`. | `normalizeResultPublishedEvent()` makes Notification Service seamlessly compatible with both `v1` and `v2`. |

### Dead-Letter Queue
- `application.notifications.dlq`: Receives exhausted `NotificationRecord` payloads and malformed unrecoverable queue messages for admin inspection (`GET /api/notifications/admin/dead-letters`) and safe replay (`POST /api/notifications/admin/dead-letters/:id/retry`).
