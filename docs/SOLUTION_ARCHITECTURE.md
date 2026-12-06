# ParikshaHub Solution Architecture

## 1. System Overview
ParikshaHub is an event-driven, multi-service public examination platform composed of an Nginx API Gateway, a React/TypeScript frontend, four domain-isolated Node.js/Express/TypeScript microservices, dedicated background BullMQ workers, four isolated PostgreSQL databases (`parikshahub`, `exam_ops_db`, `result_db`, `notification_db`), Redis (`appendonly yes`, `noeviction`), and S3-compatible Silo object storage (`pgsty/silo:latest`).

![ParikshaHub Event-Driven System Architecture](architecture-diagram.png)

```mermaid
flowchart LR
  Client["Candidate / Admin Client"] --> GW["Nginx API Gateway :4000"]
  GW -->|/api/*| APP["Application Service :4001\n(parikshahub DB)"]
  GW -->|/api/ops/*| OPS["Exam Operations Service :4002\n(exam_ops_db)"]
  GW -->|/api/results/*| RES["Result Service :4003\n(result_db)"]
  GW -->|/api/notifications/*| NOTIF["Notification Service :4004\n(notification_db)"]

  APP --> Outbox1["application-outbox-worker"]
  OPS --> Outbox2["exam-operations-consumer-worker"]
  OPS --> ACWorker["exam-operations-admit-card-worker"]
  RES --> Outbox3["result-events-worker"]
  RES --> ScoreWorker["result-scoring-worker"]
  NOTIF --> NotifWorker["notification-worker"]

  Outbox1 --> Redis["Redis + BullMQ\n(AOF + noeviction)"]
  Outbox2 --> Redis
  Outbox3 --> Redis
  Redis --> Outbox2
  Redis --> ACWorker
  Redis --> Outbox3
  Redis --> ScoreWorker
  Redis --> NotifWorker

  OPS --> Silo["Silo S3 Storage :9000"]
  ACWorker --> Silo
  ScoreWorker --> Silo
```

---

## 2. Service Responsibilities & Database Separation
Each microservice owns its schema, migrations, and Prisma client (`apps/*/generated/prisma` for downstream services so client builds never collide). Cross-database foreign keys and direct cross-service SQL queries are prohibited.

1. **Application Service (`apps/backend`, `:4001`, DB `parikshahub`)**
   - **Models:** `Candidate`, `Exam`, `ExamApplication`, `Payment`, `PaymentTransition`, `OutboxEvent`.
   - **Responsibilities:** Candidate registration/login (`bcrypt` + HttpOnly JWT cookie), exam catalog (`CCSE-2026` seed), application creation, server-side fee payment initiation, HMAC-SHA256 simulated payment webhook verification, and transactional outbox event emission (`ExamCatalogUpserted.v1`, `ApplicationConfirmed.v1`).
2. **Exam Operations Service (`apps/exam-operations-service`, `:4002`, DB `exam_ops_db`)**
   - **Models:** `ExamRef`, `ConfirmedApplicationRef`, `ExamCentre`, `CentreAllocation`, `AdmitCard`, `AdmitCardJob`, `AnswerSheetUpload`, `AnswerSheetChunk`, `ProcessedEvent`, `OutboxEvent`.
   - **Responsibilities:** Centre registry, deterministic candidate-to-centre seat/roll allocation (`FOR UPDATE` centre locking), priority-queued PDF admit-card generation, resumable chunked answer-sheet upload, SHA-256 verification, and corrupt-file quarantine.
3. **Result Service (`apps/result-service`, `:4003`, DB `result_db`)**
   - **Models:** `ExamRef`, `ConfirmedApplicationRef`, `AnswerSheetRef`, `AnswerKeyVersion`, `CandidateScore`, `ScoringJob`, `Objection`, `ObjectionPayment`, `ObjectionAuditLog`, `ResultPublicationConfig`, `ResultPublication`, `MeritListEntry`, `PublishedResultReadModel`, `ResultPublicationAuditLog`, `ProcessedEvent`, `OutboxEvent`.
   - **Responsibilities:** Versioned answer keys, deterministic scoring & rescoring, historical score preservation, paid objections with at-most-once atomic refunds, 5-gate publication eligibility, atomic merit-list publication, controlled result corrections, and rebuildable read-model projections.
4. **Notification Service (`apps/notification-service`, `:4004`, DB `notification_db`)**
   - **Models:** `NotificationRecord`, `NotificationDeliveryAttempt`, `NotificationDeadLetter`, `AggregateSequenceState`, `ProcessedEvent`.
   - **Responsibilities:** Deduplicated (`dedup_key`) candidate & department notifications across simulated SMS/Email transports, bounded retries with exponential backoff, automatic SMS → Email fallback, aggregate sequence ordering guard, and dead-letter queue inspection/retry.

---

## 3. Event-Driven Communication, Outbox & Consumer Patterns
- **Transactional Outbox (`FOR UPDATE SKIP LOCKED`):** Services write domain events into their local `outbox_events` table in the same PostgreSQL transaction as business state changes. Relay workers claim eligible rows using short lease transactions (releasing DB locks before Redis I/O), publish deterministic colon-free BullMQ job IDs (`<eventId>__<queueName>`), and back off exponentially on transient Redis failures.
- **Atomic Consumer Idempotency:** Every downstream consumer inserts `(event_id, consumer_name)` into `processed_events` via `ON CONFLICT DO NOTHING RETURNING event_id` inside the same database transaction as projection updates. Concurrent duplicates or BullMQ redeliveries become clean no-ops.
- **Queue & Worker Topology:**
  - `exam-ops.events` → `exam-operations-consumer-worker` (projections + `exam_ops_db` outbox relay)
  - `admit-card.jobs` → `exam-operations-admit-card-worker` (priority `1` regeneration vs `10` bulk PDF generation)
  - `result.events` → `result-events-worker` (`ExamRef`/`ConfirmedApplicationRef`/`AnswerSheetRef` projections + auto-scoring trigger + `result_db` outbox relay)
  - `scoring.jobs` → `result-scoring-worker` (Silo integrity check + OMR scoring + `MANUAL_REVIEW_REQUIRED` isolation)
  - `application.notifications` & `application.notifications.dlq` → `notification-worker` (SMS/Email simulation + fallback + DLQ)

---

## 4. Object Storage & API Gateway
- **Silo (`pgsty/silo:latest`, S3-compatible on `:9000`):** Stores immutable PDF admit cards (`admit-cards/...`), staged answer-sheet chunks (`answer-sheets/staging/...`), verified immutable answer sheets (`answer-sheets/immutable/...`), quarantined corrupt files (`answer-sheets/quarantine/...`), and optional objection attachments (`objections/...`). Clients never receive direct Silo credentials or presigned URLs; downloads stream only after JWT ownership & SHA-256 verification.
- **Nginx API Gateway (`apps/gateway/nginx.conf`, `:4000`):** Unified external entrypoint with Docker DNS resolver (`127.0.0.11 valid=10s`), `client_max_body_size 25m`, cookie forwarding (`Set-Cookie`), and prefix routing (`/api/ops/` → `:4002`, `/api/results/` → `:4003`, `/api/notifications/` → `:4004`, `/api/` → `:4001`).

---

## 5. Key Reliability & Consistency Decisions
- **Partial Unique Indexes for Active Invariants:**
  - One active `ISSUED` admit card per `(allocation_id)` (`admit_cards`) while revoking older versions for history.
  - One valid answer sheet per `(exam_id, application_id)` and unique checksum per exam (`answer_sheet_uploads`).
  - One `isCurrent = true` score per `(exam_id, application_id)` (`candidate_scores`) while retaining every past key run.
  - One `PAID | REFUNDED` payment per objection (`objection_payments`) + conditional `UPDATE ... WHERE status = 'PAID'` preventing double refunds under concurrency.
  - One active publication per exam (`result_publications_one_active_per_exam_idx`) paired with `pg_advisory_xact_lock(hashtext(examId))`.
- **Decoupled Result Read Model:** Published candidate results and paginated merit lists serve from `published_result_read_models`, remaining completely available even if `result-scoring-worker` or Redis queues are offline.
