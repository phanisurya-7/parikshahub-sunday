# ParikshaHub — 3-Minute Assessment Walkthrough Script

**Target Duration:** ~2:50 – 3:00  
**Audience:** Technical evaluators reviewing architecture, correctness, reliability, and live operation.

> **Before Recording Checklist (Do Not Claim Already Recorded):**
> - Ensure Docker Desktop is running and `docker compose up -d --build` has all 15 containers healthy.
> - Open Terminal 1 (Repository root `parikshahub`), Terminal 2 (API / worker logs), and Browser (`http://localhost:5173` + `http://localhost:9001` Silo console).
> - Verify `CCSE-2026` is seeded: `curl http://localhost:4000/api/exams`.

---

### [0:00 – 0:20] Project Overview & Architecture
- **Screen:** Show [docs/SOLUTION_ARCHITECTURE.md](SOLUTION_ARCHITECTURE.md) diagram and `docker compose ps` in Terminal 1.
- **Narration:**  
  "ParikshaHub is an event-driven public examination system built as four isolated Node.js/TypeScript microservices behind an Nginx API Gateway (`:4000`): Application Service (`parikshahub` DB), Exam Operations Service (`exam_ops_db`), Result Service (`result_db`), and Notification Service (`notification_db`), backed by PostgreSQL, Redis/BullMQ with AOF + noeviction, and Silo S3 object storage."

### [0:20 – 0:50] Candidate Registration, Application & Payment Idempotency
- **Screen:** Browser (`http://localhost:5173`) or Terminal running `npm run scenarios -- --scenario payment-duplicate`.
- **Narration & Commands:**  
  ```bash
  npm run scenarios -- --scenario payment-duplicate
  ```
  "First, candidate registration hashes passwords with `bcrypt`, issues HttpOnly JWT cookies, and never returns secrets. Payments calculate fees server-side from PostgreSQL. Sending 3 concurrent HMAC-signed callbacks creates strictly one `SUCCESS` payment, one `CONFIRMED` application, and one transactional outbox `ApplicationConfirmed.v1` event."

### [0:50 – 1:20] Centre Allocation & Admit-Card Worker Recovery
- **Screen:** Terminal 1 running `centre-allocation` and `admit-card-recovery`.
- **Narration & Commands:**  
  ```bash
  npm run scenarios -- --scenario centre-allocation
  npm run scenarios -- --scenario admit-card-recovery
  ```
  "Deterministic allocation sorts candidates and centres stably—re-running with reversed input assigns identical seats and rolls while rejecting over-capacity (`409`). Next, we stop the admit-card worker, enqueue bulk generation, restart the worker, verify recovered PDFs in Silo via authenticated SHA-256 downloads, and trigger high-priority regeneration creating v2 while keeping v1 revoked history."

### [1:20 – 1:50] Resumable Answer-Sheet Upload, Quarantine & Scoring
- **Screen:** Terminal 1 running `answer-sheet-resumable` (and mention Silo Web Console `:9001`).
- **Narration & Commands:**  
  ```bash
  npm run scenarios -- --scenario answer-sheet-resumable
  ```
  "Answer-sheet uploads stage chunks in Silo, support resume on interruption, deduplicate repeated chunks and completions, reject duplicate exam checksums (`409`), and quarantine corrupt payloads (`422`) without emitting scoring events. Valid sheets flow via `AnswerSheetUploaded.v1` to `scoring.jobs`, while unreadable OMR markers route safely to `MANUAL_REVIEW_REQUIRED`."

### [1:50 – 2:20] Answer-Key Revision, Objections & Atomic Result Publication
- **Screen:** Terminal 1 running `key-revision-rescoring`.
- **Narration & Commands:**  
  ```bash
  npm run scenarios -- --scenario key-revision-rescoring
  ```
  "Candidate objections verify application ownership and issue at-most-once atomic refunds upon acceptance. Revising an answer key creates a new immutable key version, rescores sheets even across a scoring worker restart, and preserves prior v1 scores alongside active v2 scores. Result publication enforces 5 eligibility gates including an injectable release clock and `pg_advisory_xact_lock`."

### [2:20 – 2:45] Notifications, SMS-to-Email Fallback & Offline Read Model
- **Screen:** Terminal 1 running `publication-and-notifications`.
- **Narration & Commands:**  
  ```bash
  npm run scenarios -- --scenario publication-and-notifications
  ```
  "Notice two key resilience guarantees: first, candidate result reads and paginated merit lists stay online even while we stop `result-scoring-worker`, and projections rebuild cleanly with zero duplicate alerts. Second, when simulated SMS fails on delivery, the notification worker automatically falls back to Email without duplicate SMS sends, supports Dead-Letter Queue retries, and sends department notices on controlled result corrections."

### [2:45 – 3:00] Tests, Load Benchmark & Closing
- **Screen:** Terminal showing `npm test --workspaces` + `npm run load-test` summary table.
- **Narration & Commands:**  
  ```bash
  npm run scenarios
  npm run load-test
  ```
  "All builds, unit tests, PostgreSQL integration tests, load benchmarks, and documentation (`ASSESSMENT_COVERAGE.md`, `LOAD_TEST_REPORT.md`, `OPERATIONS_RUNBOOK.md`) are reproducible locally via single commands, leaving the seeded `CCSE-2026` exam intact."
