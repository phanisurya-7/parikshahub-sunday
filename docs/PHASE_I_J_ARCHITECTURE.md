# ParikshaHub Phase I + J Architecture, Lifecycles, Runbook & Test Matrix

## 1. Service Ownership & Isolation
All four backend services maintain separate PostgreSQL databases and Prisma schemas with **no cross-database foreign keys or direct SQL queries across service boundaries**:

| Service | Internal Port | Database | Gateway Prefix | Async Workers |
| --- | --- | --- | --- | --- |
| Application Service (`apps/backend`) | `4001` | `parikshahub` | `/api/*` | `application-outbox-worker` |
| Exam Operations Service (`apps/exam-operations-service`) | `4002` | `exam_ops_db` | `/api/ops/*` | `exam-operations-consumer-worker`, `exam-operations-admit-card-worker` |
| Result Service (`apps/result-service`) | `4003` | `result_db` | `/api/results/*` | `result-events-worker`, `result-scoring-worker` |
| Notification Service (`apps/notification-service`) | `4004` | `notification_db` | `/api/notifications/*` | `notification-worker` |

---

## 2. Phase I — Result Publication Lifecycle

### 2.1 Publication Eligibility Gates
All 5 eligibility gates are verified inside the publication PostgreSQL transaction (advisory lock `pg_advisory_xact_lock(hashtext(examId))`):
1. **Configured Release Time Reached:** `nowFn() >= config.releaseAt` (uses injectable clock `now?: () => Date` so time-gated tests run without sleeps).
2. **Final Answer Key Published:** Exam has a `PUBLISHED` `AnswerKeyVersion` with `isFinal = true`.
3. **Complete Scoring Coverage:** Every `ConfirmedApplicationRef` has an `AnswerSheetRef`, an active `CandidateScore` with `status = SCORED`, and zero `ScoringJob`s in `QUEUED | RUNNING | FAILED | MANUAL_REVIEW_REQUIRED` for the final key.
4. **Key Consistency:** Every current score references `finalKey.id` (outdated key versions block publication with `409`).
5. **Algorithm & Normalization Consistency:** `scoringAlgorithmVersion` and `normalizationVersion` match `ResultPublicationConfig`.

### 2.2 Deterministic Ranking & Tie-Breaking
Normalization (`computeNormalizedScore`):
- When `normalizationEnabled = false`: `normalizedScore = rawScore`.
- When `normalizationEnabled = true`: `normalizedScore = round((rawScore / maxScore) * 100, 4)`.

Ranking order (`rankMeritCandidates`):
1. `normalizedScore` descending
2. `rawScore` descending
3. `correctCount` descending
4. `incorrectCount` ascending
5. `applicationNumber` ascending (lexicographic stable final tie-breaker)

### 2.3 Atomic Publication & Read-Model Independence
Inside a single PostgreSQL transaction:
- Validates eligibility under `pg_advisory_xact_lock(hashtext(examId))`.
- Preserves any prior publications (`isActive = false`), enforced by partial unique index `result_publications_one_active_per_exam_idx`.
- Creates immutable `ResultPublication`, `MeritListEntry` rows, refreshes `PublishedResultReadModel`, inserts `ResultPublicationAuditLog`, and writes `ResultPublished.v2` (`aggregateSequence = publicationVersion`) to `result_db.outbox_events`.
- Repeated/concurrent requests for the same active `(answerKeyVersionId, scoringAlgorithmVersion, normalizationVersion)` return `idempotent: true` with HTTP `200` without duplicating publications or outbox events.
- Candidate endpoints (`GET /api/results/published/:applicationId`, `GET /api/results/published/my`, `GET /api/results/merit-list/:examId`) query `published_result_read_models` and `result_publications` directly and remain online even if `result-scoring-worker` or Redis queues are down.

### 2.4 Controlled Correction Workflow
- `POST /api/results/publications/:examId/correct` never mutates an existing `ResultPublication` snapshot.
- Creates `publicationVersion + 1` with `isCorrection = true`, `previousPublicationId`, and `correctionReason`, switches active pointers + `PublishedResultReadModel` atomically, logs `CORRECTED` audit entry, and emits `ResultPublished.v2` (`isCorrection = true`, `departmentNotificationRequired = true`).

---

## 3. Phase J — Notification Lifecycle & Fallback Behavior

### 3.1 Supported Events & Channels
- **Consumed Queue:** `application.notifications` (`AdmitCardIssued.v1`, `ResultPublished.v1`, `ResultPublished.v2`).
- **Channels:** Local simulated **SMS** (`SIMULATED_SMS_GATEWAY`) and **EMAIL** (`SIMULATED_EMAIL_SMTP`) — zero external paid providers.
- **Deduplication:** PostgreSQL `processed_events` (`ON CONFLICT DO NOTHING RETURNING event_id`) plus unique `notifications.dedup_key` (`${logicalKey}__${channel}`) prevent duplicate notifications across duplicate deliveries, retries, and concurrent races while permitting fallback on a distinct channel (`EMAIL`).

### 3.2 Failure, Exponential Backoff, Automatic Fallback & Dead-Lettering
1. A notification is never marked `SENT` until transport succeeds; each failure inserts a `notification_delivery_attempts(FAILED)` row.
2. Retries (`1..maxAttempts - 1`) schedule exponential backoff (`baseMs * 2^(attempt - 1)` capped at `60s`) onto `application.notifications`.
3. **SMS -> Email Automatic Fallback:** When an SMS notification exhausts `maxAttempts` and a fallback email is present, SMS transitions to `FAILED` (`fallbackTriggered = true`), an `EMAIL` record (`dedupKey = ${logicalKey}__EMAIL`, `fallbackFromChannel = SMS`) is created idempotently, and Email delivery runs immediately.
4. **Dead-Letter Queue (DLQ):** When all attempts fail with no remaining fallback, status transitions to `DEAD_LETTER`, `notification_dead_letters` is persisted, and the payload is pushed to `application.notifications.dlq`.

---

## 4. Operational Runbook

### 4.1 Worker Recovery & Bounded Retries
- **Outbox Relays (`application-outbox-worker`, `exam-operations-consumer-worker`, `result-events-worker`):** Use PostgreSQL `FOR UPDATE SKIP LOCKED` with lease expiry and exponential backoff. Restarting a crashed worker automatically reclaims expired leases cleanly.
- **BullMQ Consumers & Workers (`result-scoring-worker`, `notification-worker`):** Use deterministic job IDs (using `__` separator; no colons for BullMQ v5 compatibility) and PostgreSQL idempotency tables. Restarting a crashed worker resumes queued/stalled jobs without duplicate writes or duplicate sends.

### 4.2 Inspecting & Retrying Dead-Letter Notifications
1. Inspect unresolved dead-letters via gateway:
   `GET /api/notifications/admin/dead-letters?onlyUnresolved=true` (Header: `x-admin-api-key`)
2. Retry with optional corrected destination address:
   `POST /api/notifications/admin/dead-letters/:id/retry` with JSON body `{ "overrideRecipientAddress": "corrected@simulated.parikshahub.local" }`
   *(Note: Re-retrying an already `SENT` notification is rejected with `409 Conflict`.)*

### 4.3 Rebuilding Result Read-Model Projections
- `POST /api/results/admin/projections/rebuild` (Header: `x-admin-api-key`, optional `{ "examId": "<uuid>" }`)
- Reconstructs `published_result_read_models` purely from active `result_publications` + `merit_list_entries` inside a transaction.
- **Safety:** Repeatable, creates zero duplicate entries, preserves all historical publication versions, logs `PROJECTION_REBUILT` in `result_publication_audit_logs`, and **emits zero outbox/notification events**.

---

## 5. Assessment Scenario Test Matrix

| # | Assessment Scenario | Verified By |
| --- | --- | --- |
| 1 | Publication rejected if any eligible answer sheet is unscored | `apps/result-service/src/__tests__/publication.pg.test.ts` |
| 2 | Publication rejected if a score uses outdated answer-key version | `apps/result-service/src/__tests__/publication.pg.test.ts` |
| 3 | Publication rejected before configured release time (injectable clock) | `apps/result-service/src/__tests__/publication.pg.test.ts` |
| 4 | Publication succeeds at release time when all gates pass | `apps/result-service/src/__tests__/publication.pg.test.ts` |
| 5 | Concurrent publication requests create only one active publication | `apps/result-service/src/__tests__/publication.pg.test.ts` |
| 6 | Candidate result reads succeed while scoring worker is offline | `apps/result-service/src/__tests__/publication.pg.test.ts` & Live E2E |
| 7 | Result correction creates new immutable publication & preserves old | `apps/result-service/src/__tests__/publication.pg.test.ts` |
| 8 | Duplicate `ResultPublished` delivery does not duplicate notifications | `apps/notification-service/src/__tests__/notification.pg.test.ts` |
| 9 | SMS failure triggers Email fallback without duplicate SMS sends | `apps/notification-service/src/__tests__/notification.pg.test.ts` |
| 10 | Notification retries & dead-letter handling + admin safe retry | `apps/notification-service/src/__tests__/notification.pg.test.ts` |
| 11 | Duplicate & out-of-order events (`aggregateSequence`) do not corrupt state | `apps/notification-service/src/__tests__/notification.pg.test.ts`, `resilience.pg.test.ts` |
| 12 | Old `v1` events remain compatible alongside `v2` schema evolution | `packages/contracts/src/__tests__/contracts.test.ts`, `notification.pg.test.ts` |
| 13 | Merit-list projection rebuildable without duplicates or re-notifying | `apps/result-service/src/__tests__/publication.pg.test.ts` |
| 14 | Department notifications generated on published result correction | `apps/notification-service/src/__tests__/notification.pg.test.ts` & Live E2E |

---

## 6. Assumptions & Known Limitations
1. **Inline Recipient Snapshots on `ResultPublished.v2`:** Notification Service stays strictly decoupled from `parikshahub` and `result_db` by receiving candidate contact & score snapshots in `ResultPublished.v2.recipients` (and falling back deterministically for legacy `v1` events without `recipients`). For very large exams (e.g. >10k candidates), batching `ResultPublished` into paginated recipient chunks would be warranted in a future phase.
2. **Simulated Transport:** SMS & Email transports log locally and write attempt audit rows (`SIMULATED_SMS_GATEWAY` / `SIMULATED_EMAIL_SMTP`); real SMTP/SMS provider adapters can be plugged into `DeliveryTransport` without touching service logic.
3. **Notification Ordering Scope:** `aggregateSequence` protects same `(eventType, aggregateId)` monotonic streams (such as `ResultPublished` per `examId` and `AdmitCardIssued` per `admitCardId`). Legacy events without `aggregateSequence` default gracefully to idempotency via `processed_events` + `dedup_key`.
