# ParikshaHub Operations Runbook

## 1. Fresh Local Setup & Database Migrations
1. Copy `.env.example` to `.env` and populate strong random values for `JWT_SECRET`, `ADMIN_API_KEY`, and `PAYMENT_WEBHOOK_SECRET`.
2. Install workspace packages:
   ```bash
   npm install
   ```
3. Build shared contracts first (`packages/contracts`), then start infrastructure and all microservices:
   ```bash
   docker compose up -d --build
   ```
   - `infra/postgres/init-databases.sql` ensures `exam_ops_db`, `result_db`, and `notification_db` exist on fresh PostgreSQL volumes alongside `parikshahub`.
   - Each service Dockerfile runs `npx prisma migrate deploy` for its database before booting HTTP traffic.
4. To verify migration state per database manually:
   ```bash
   docker exec parikshahub-postgres psql -U parikshahub -d parikshahub -c "SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY finished_at;"
   docker exec parikshahub-postgres psql -U parikshahub -d exam_ops_db -c "SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY finished_at;"
   docker exec parikshahub-postgres psql -U parikshahub -d result_db -c "SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY finished_at;"
   docker exec parikshahub-postgres psql -U parikshahub -d notification_db -c "SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY finished_at;"
   ```

---

## 2. Starting, Stopping & Checking Service Health
- Start stack: `docker compose up -d --build`
- Stop stack cleanly (preserving database & Silo volumes): `docker compose down`
- Inspect all 15 container states:
  ```bash
  docker compose ps --format "table {{.Name}}\t{{.State}}\t{{.Status}}"
  ```
- Gateway & Service Health Checks:
  - Gateway: `GET http://localhost:4000/gateway-health`
  - Application Service: `GET http://localhost:4000/api/health`
  - Internal Exam Ops / Result / Notification healthchecks run inside Docker every 10s (`http://127.0.0.1:4002/api/health`, `:4003/api/health`, `:4004/api/health`).

---

## 3. Worker Restart & Crash Recovery
All background workers are safe to stop/kill and restart at any time:
- **Admit Card Worker (`parikshahub-exam-operations-admit-card-worker`):**
  - BullMQ stalls are detected after `lockDuration` (`30s` prod / test configurable) and retried automatically; active `ISSUED` uniqueness + `allocation` row locking (`FOR UPDATE`) prevents duplicate issued cards.
- **Scoring Worker (`parikshahub-result-scoring-worker`):**
  - If killed mid-job, `CandidateScore` + `ScoringJob` + `AnswerSheetScored` outbox were never committed atomically. Restarting recovers stalled/queued jobs cleanly (`docker compose restart result-scoring-worker`).
  - Candidate reads (`GET /api/results/published/:applicationId`, `GET /api/results/merit-list/:examId`) serve from `published_result_read_models` and remain unaffected while `result-scoring-worker` is restarting.
- **Outbox Relays (`application-outbox-worker`, `exam-operations-consumer-worker`, `result-events-worker`):**
  - Use PostgreSQL `FOR UPDATE SKIP LOCKED` with lease timeouts (`30s`). Crashed relay leases expire and are reclaimed safely on restart.

---

## 4. Queue & Redis Persistence Inspection
Verify Redis AOF & `noeviction` configuration (critical so BullMQ job state/locks are never evicted):
```bash
docker exec parikshahub-redis redis-cli CONFIG GET appendonly
docker exec parikshahub-redis redis-cli CONFIG GET maxmemory-policy
```
Inspect BullMQ queue lengths (waiting/active/failed/completed):
```bash
docker exec parikshahub-redis redis-cli LLEN bull:scoring.jobs:wait
docker exec parikshahub-redis redis-cli LLEN bull:application.notifications:wait
docker exec parikshahub-redis redis-cli LLEN bull:application.notifications.dlq:wait
```

---

## 5. Notification Retries & Dead-Letter Queue (DLQ) Handling
1. View unresolved dead-lettered notifications:
   ```bash
   curl -H "x-admin-api-key: $ADMIN_API_KEY" "http://localhost:4000/api/notifications/admin/dead-letters?onlyUnresolved=true"
   ```
2. Safely retry a specific dead-letter record (optionally overriding a bouncing address):
   ```bash
   curl -X POST -H "x-admin-api-key: $ADMIN_API_KEY" -H "Content-Type: application/json" \
     -d '{"overrideRecipientAddress":"valid.recipient@simulated.parikshahub.local"}' \
     "http://localhost:4000/api/notifications/admin/dead-letters/<DEAD_LETTER_ID>/retry"
   ```
   - Attempting to retry an already-`SENT` notification returns `409 Conflict`, preventing duplicate delivery.

---

## 6. Result Projection Rebuild Procedure
If `published_result_read_models` needs recovery or verification after maintenance:
```bash
curl -X POST -H "x-admin-api-key: $ADMIN_API_KEY" -H "Content-Type: application/json" \
  -d '{"examId":"<OPTIONAL_EXAM_UUID>"}' \
  "http://localhost:4000/api/results/admin/projections/rebuild"
```
- Reads only from durable active `result_publications` + `merit_list_entries` inside a transaction.
- Preserves all publication versions (`v1`, `v2`, ...), creates zero duplicate rows, writes `PROJECTION_REBUILT` audit entries, and emits **zero** notification events (`notificationsEmitted: 0`).

---

## 7. Object Storage (Silo) Verification
- Check Silo health: `curl http://localhost:9000/minio/health/live`
- Open Silo Web Console: `http://localhost:9001` (credentials from `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`, default bucket `parikshahub-uploads`).
- Every stored admit card and answer sheet verifies SHA-256 on upload completion and before scoring/streaming.

---

## 8. Common Failures & Troubleshooting
| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| `Confirmed application reference not found (404)` on immediate upload | Consumer worker hasn't processed `ApplicationConfirmed.v1` yet (eventual consistency ~200–500ms) | Inspect `exam-operations-consumer-worker` logs; retry upload initiate cleanly. |
| `409 Result publication blocked` | Missing scored sheets, outdated key version on a score, `MANUAL_REVIEW_REQUIRED` sheet, or `now < releaseAt` | Call `GET /api/results/publications/:examId/eligibility` to read exact `reasons[]`. |
| Candidate SMS failed in `notifications` | Simulated carrier trigger (`FAIL_SMS` / ending `0000`) | Expected behavior: verify `fallbackTriggered=true` and paired `EMAIL` record (`fallbackFromChannel=SMS`, `status=SENT`). |
| `401` or `503` on Admin APIs | Missing `x-admin-api-key` header or unset `ADMIN_API_KEY` in `NODE_ENV=production` | Pass matching `x-admin-api-key` header from `.env`. |
