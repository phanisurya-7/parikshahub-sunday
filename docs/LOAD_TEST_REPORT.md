# ParikshaHub Load Test Report & Scaling Analysis

## 1. Test Environment & Local Constraints
- **Host / Runtime:** Local Windows Docker Desktop WSL2 VM (~`3.664 GiB` total container memory limit across 15 running containers).
- **Tool:** Custom reproducible Node.js HTTP/1.1 connection-pooled harness (`scripts/load/run-load-test.mjs`), executed via `npm run load-test` against the Nginx API Gateway (`http://localhost:4000`). External tools (`k6`, `artillery`, `autocannon`) were not installed locally.
- **Safety:** Uses ephemeral synthetic fixture data (`LOADTEST_<ts>`), executes zero duplicate payment writes during load phases, and cleans up only its own records in `finally` (`CCSE-2026` untouched).

---

## 2. Workload, Phases & Pass/Fail Thresholds
Each run executes three phases against Gateway `:4000` (4% `POST /api/auth/login` + 96% read/session validation across `GET /api/auth/me`, `GET /api/exams`, `GET /api/applications/me`, `GET /api/ops/admit-cards/:applicationId`, `GET /api/results/published/:applicationId`, `GET /api/results/merit-list/:examId?page=1&pageSize=10`):
1. **Ramp-Up:** `4.0s` at `concurrency / 2`
2. **Steady-State:** `10.0s` at full configured `concurrency`
3. **Ramp-Down:** `3.0s` at `concurrency / 4`

Configured thresholds in `scripts/load/run-load-test.mjs`:
- **Error rate:** `<= 1.0%`
- **Non-login aggregate read `p95`:** `<= 250 ms`
- **Bcrypt login `p95` (single local container, pure-JS `bcryptjs` cost=12):** `<= 4500 ms`

---

## 3. Actual Measured Results

### Run A — Baseline Steady Run (`concurrency=8`, `npm run load-test`, `LOADTEST_1796554123813`)
- **Duration:** `20.76 s` | **Total Requests:** `913` | **Throughput:** `43.98 req/s` | **Errors:** `0 (0%)`
- **Aggregate Non-Login Reads:** `p50 = 14.81 ms`, `p95 = 58.35 ms`, `p99 = 874.36 ms`
- **Threshold Outcome:** `errorRate <= 1% (PASS)`, `readP95 <= 250ms (PASS)`, `loginP95 <= 4500ms (PASS)`

| Endpoint | Requests | Errors | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `auth_login` (`POST`) | 39 | 0 | 445.88 | 2141.67 | 1977.22 | 3764.67 | 3815.93 | 3815.93 |
| `auth_me` (`GET`) | 133 | 0 | 4.87 | 195.92 | 19.55 | 1031.51 | 2537.25 | 2650.45 |
| `exams_list` (`GET`) | 149 | 0 | 5.11 | 25.96 | 13.31 | 26.15 | 452.07 | 452.71 |
| `applications_me` (`GET`) | 152 | 0 | 4.87 | 14.64 | 14.07 | 25.04 | 29.03 | 34.69 |
| `admit_card_meta` (`GET`) | 152 | 0 | 5.47 | 16.69 | 14.64 | 28.92 | 45.45 | 48.14 |
| `published_result` (`GET`) | 144 | 0 | 5.75 | 14.86 | 14.42 | 27.24 | 29.35 | 30.72 |
| `merit_list_page` (`GET`) | 144 | 0 | 6.32 | 21.70 | 16.46 | 27.82 | 31.36 | 39.78 |

**Container Resource Snapshot (post-Run A):**
- `result-service`: `143.5 MiB` | `exam-operations-service`: `114.3 MiB` | `application-service`: `98.64 MiB` | `notification-service`: `78.06 MiB`
- `postgres`: `149.6 MiB` | `minio` (Silo): `147.4 MiB` | `redis`: `18.54 MiB` | `gateway`: `22.59 MiB` | All workers: `46–68 MiB` each.

### Run B — Earlier Stress Observation (`concurrency=16`, `LOADTEST_1796553916579`)
- At `concurrency=16` (~5% login ratio), total requests were `558` over `63.08 s` (`8.85 req/s`) with **`15` errors (`2.69%`)** concentrated on `application-service` endpoints (`auth_me`: 3, `exams_list`: 6, `applications_me`: 4, `admit_card_meta`: 2), while `published_result` (`113` reqs) and `merit_list_page` (`83` reqs) still had **`0` errors**.

---

## 4. Bottlenecks Observed (Measured)
1. **CPU-Bound `bcryptjs` (`cost=12`) Blocking `application-service` Event Loop:** Single-threaded pure-JS password verification took `~446 ms` minimum per login. Under concurrent logins (`>= 16` workers), `application-service`'s single Node.js event loop starved co-located read routes (`auth_me` tail `p95 = 1031–1550 ms` and `2.69%` timeouts/errors at `concurrency=16`), whereas isolated `result-service` & `exam-operations-service` stayed at `p95 <= 29 ms` (`0%` errors at `concurrency=8`).
2. **Gateway Dynamic `$variable` Proxy Sockets:** `apps/gateway/nginx.conf` uses `proxy_pass $upstream` without `upstream ... { keepalive }`, creating new TCP connections to backend services per request.

---

## 5. Scaling Strategy & Estimates for 9 Lakh Applicants / 450 Centres / 30 Districts

> **Note:** All figures in this section are **engineering estimates/projections** based on our measured per-request profiles — *not* executed 9-lakh benchmarks.

| Target Dimension | Assessment Estimate | Architectural Scaling Plan |
| --- | --- | --- |
| **Auth / Login Burst** | Est. peak ~2k–5k logins/min on result day | Split `/api/auth/login` or offload password hashing to worker threads / native Argon2/bcrypt C++ bindings; scale `application-service` stateless replicas behind load-balanced Nginx `upstream` keepalive pools. |
| **Independent Service Scaling** | Read-heavy bursts (~95% reads during admit-card & result release) | Scale `exam-operations-service` and `result-service` independently from `application-service`; keep `PublishedResultReadModel` separate from `result-scoring-worker`. |
| **Database Indexing & Pooling** | 9L rows across `exam_applications`, `merit_list_entries`, `notifications` (~300–600 MB active index footprint) | PgBouncer transaction pooling in front of PostgreSQL; existing composite & partial indexes support keyset/offset merit pagination; shard/partition `merit_list_entries` and `candidate_scores` by `exam_id` if multi-exam archive grows. |
| **Queue Partitioning & Backpressure** | 9L admit cards + 9L scoring jobs + 9L notifications | Scale `exam-operations-admit-card-worker` (`CONCURRENCY`), `result-scoring-worker`, and `notification-worker` horizontally; use BullMQ `limiter` options for downstream SMS/SMTP rate limits; isolate DLQs (`application.notifications.dlq`). |
| **Object Storage (Silo / S3)** | 9L PDFs (~50 KB = ~45 GB) + 9L OMR scans (~200 KB–1 MB = ~180–900 GB) | Move local `pgsty/silo` volume to multi-node distributed S3 with object key prefix partitioning (`<examId>/<applicationId>/...`). |
| **Notification Batching** | 9L `ResultPublished` alerts | Replace inline `ResultPublished.v2.recipients` array (adequate for small/medium batches) with chunked batch events (`ResultNotificationBatch` of 500–1,000 candidates per message) so Redis/BullMQ payload size stays `< 256 KB`. |
| **Read-Model Caching & Monitoring** | Sub-50ms result lookup under result-day spike | Place Redis read-through cache / CDN edge caching (respecting JWT ownership for `/published/:applicationId` and public short-TTL cache for `/merit-list/:examId?page=...`), plus Prometheus queue lag + PostgreSQL lock/connection + HTTP p95 alerting. |
