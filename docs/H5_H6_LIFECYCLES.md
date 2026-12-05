# ParikshaHub Phase H5 + H6 Architecture & Lifecycles

This document covers **Answer-Sheet Upload (`apps/exam-operations-service`)**, **Scoring, Answer-Key Management, Objections, Paid Refunds, and Rescoring (`apps/result-service`)** behind the API Gateway (`:4000`).

---

## 1. Service Ownership & Event Topology

| Service | Internal Port | Database | Gateway Prefix | Primary Responsibilities |
| --- | --- | --- | --- | --- |
| `exam-operations-service` | `4002` | `exam_ops_db` | `/api/ops/` | Centres, Allocations, Admit Cards, **Resumable Answer-Sheet Uploads & Quarantine** |
| `result-service` | `4003` | `result_db` | `/api/results/` | **Answer Keys, Deterministic Scoring, Objections, At-Most-Once Refunds, Rescoring** |

### Domain Event Contracts (`@parikshahub/contracts`)
1. **`AnswerSheetUploaded.v1`** -> written atomically to `exam_ops_db.outbox_events`, relayed to `result.events`.
2. **`AnswerKeyPublished.v1`** -> written atomically to `result_db.outbox_events`, relayed to `scoring.jobs`.
3. **`AnswerSheetScored.v1`** -> written atomically to `result_db.outbox_events`, relayed to `result.events`.
4. **`ExamCatalogUpserted.v1` & `ApplicationConfirmed.v1`** -> consumed from `result.events` into `exam_refs` & `confirmed_application_refs` with `processed_events` (`ON CONFLICT DO NOTHING RETURNING event_id`).

---

## 2. Answer-Sheet Upload & Quarantine Lifecycle (`exam-operations-service`)

1. **`POST /api/ops/answer-sheets/initiate`** (`x-admin-api-key`)
   - Verifies confirmed application (`confirmed_application_refs`) and `ALLOCATED` centre assignment (`centre_allocations`).
   - Supports idempotent resume by `idempotencyKey`: returns `uploadedChunks: number[]` so interrupted uploads resume only missing chunks.
   - Prevents duplicate valid uploads per `(examId, applicationId)` and duplicate SHA-256 checksums within an exam (`409 Conflict`).
2. **`PUT /api/ops/answer-sheets/:uploadId/chunks/:chunkIndex`**
   - Decodes Base64 chunk payload, verifies optional `chunkSha256`, stages chunk in Silo under `answer-sheets/staging/...`, and upserts `answer_sheet_chunks`.
3. **`POST /api/ops/answer-sheets/:uploadId/complete`**
   - Idempotent if upload is already `UPLOADED | PROCESSING | COMPLETED`.
   - Assembles chunks in order, validates exact `totalSizeBytes`, overall `SHA-256` checksum, and file header/JSON signature (`%PDF-`, PNG, JPEG, or JSON object).
   - **Corrupt path:** stores object under `answer-sheets/quarantine/...`, marks `status = QUARANTINED` and `review_status = PENDING_REVIEW`, returns HTTP `422`, and emits **no** `AnswerSheetUploaded` event.
   - **Valid path:** writes immutable Silo object (`answer-sheets/immutable/...`), atomically marks `UPLOADED` and writes `AnswerSheetUploaded.v1` to `exam_ops_db.outbox_events`.
4. **`POST /api/ops/answer-sheets/:uploadId/quarantine-review`**
   - Records `APPROVED` / `REJECTED` manual review decision, reviewer note, and `reviewedAt`.

---

## 3. Scoring, Key Versioning, Objections & Rescoring (`result-service`)

### 3.1 Answer-Key Versioning & Rescoring
- **`POST /api/results/answer-keys`** (Admin): Creates sequential `DRAFT` `AnswerKeyVersion` (`questions`: `correctOptions`, `marksPerCorrect`, `negativeMarksPerWrong`, `marksPerUnattempted`, `isDropped`, `droppedFullMarks`).
- **`POST /api/results/answer-keys/:id/publish`** (Admin): Atomically marks version `PUBLISHED`, supersedes older `PUBLISHED` versions (`SUPERSEDED` — preserved permanently), writes `AnswerKeyPublished.v1` to `result_db.outbox_events`, and idempotently enqueues `ScoringJob` rows with BullMQ v5 safe `jobId` (`score__<examId>__<applicationId>__akv<keyId>__v<n>`).
- **`POST /api/results/answer-keys/:id/revise`** (Admin): Creates next sequential immutable version with revised solutions/dropped questions, publishes it, and triggers rescoring while leaving previous `AnswerKeyVersion` and historical `CandidateScore` rows intact (`isCurrent = false`).
- **`POST /api/results/rescore`** (Admin): Manually re-enqueues scoring jobs for an entire exam or selected `applicationIds`.

### 3.2 Deterministic Scoring Worker (`result-scoring-worker`)
- Consumes `scoring.jobs` (`concurrency`, `lockDuration`, `stalledInterval`).
- Downloads answer sheet from Silo and verifies `SHA-256` against `answer_sheet_refs.checksum_sha256` (transient storage failures trigger BullMQ exponential backoff retries).
- Evaluates valid OMR responses deterministically against the exact `AnswerKeyVersion`.
- Routes `{ unreadable: true }` or non-JSON binary scans without extracted OMR data to `status = MANUAL_REVIEW_REQUIRED` cleanly without throwing or assigning silent zero marks.
- Atomically flips prior active `CandidateScore.isCurrent = false`, inserts the new `CandidateScore` (`isCurrent = true`, enforced by partial unique index `candidate_scores_one_current_per_app_idx`), marks `ScoringJob` complete, and writes `AnswerSheetScored.v1` to `result_db.outbox_events`.

### 3.3 Candidate & Admin Reads
- `GET /api/results/answer-keys` / `GET /api/results/answer-keys/:id` — published keys.
- `GET /api/results/scores/my` / `GET /api/results/scores/:applicationId` — authenticated candidate active score and full historical scoring runs across key versions.
- `GET /api/results/admin/scores` / `GET /api/results/admin/scoring-jobs` — admin score/manual-review/job visibility.

### 3.4 Objections & At-Most-Once Refunds
- **`POST /api/results/objections`** (Candidate): Verifies application ownership (`confirmed_application_refs`) and question presence in a published `AnswerKeyVersion`, uploads optional Silo evidence, and records an initial `objection_audit_logs` entry.
- **`POST /api/results/objections/:id/pay`** (Candidate): Idempotent fee payment (`objection_payments.idempotency_key` + partial unique index `objection_payments_one_paid_or_refunded_idx`).
- **`POST /api/results/objections/:id/review`** (Admin): Transitions objection via conditional SQL `UPDATE ... WHERE status IN ('SUBMITTED','PAID','UNDER_REVIEW')`; when `decision = 'ACCEPTED'`, executes conditional `UPDATE objection_payments ... WHERE status = 'PAID'`, guaranteeing **at-most-once refund** even under concurrent review requests, with full `objection_audit_logs` traceability.
