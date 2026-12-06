# ParikshaHub

**ParikshaHub** is an event-driven public examination management platform spanning candidate registration, applications, idempotent payment confirmation, deterministic centre allocation, priority PDF admit-card generation, resumable OMR answer-sheet upload, answer-key versioning, objections/refunds, atomic result publication, and reliable notifications with SMS-to-Email fallback and DLQ replay.

## Architecture Overview
Four independent Node.js/Express/TypeScript microservices sit behind an Nginx API Gateway (`:4000`), each owning its own PostgreSQL database (zero cross-database foreign keys) and communicating asynchronously via PostgreSQL **Transactional Outbox (`FOR UPDATE SKIP LOCKED`)**, **Redis/BullMQ** (`appendonly yes`, `noeviction`), **PostgreSQL `processed_events` inboxes**, and **Silo (`pgsty/silo:latest`)** S3 object storage:

| Service / Component | Port | Database / Store | Gateway Route |
| --- | --- | --- | --- |
| Nginx API Gateway (`apps/gateway`) | `4000` | — | Entrypoint (`/gateway-health`) |
| Frontend (`apps/frontend`) | `5173` | — | React + Vite + TS |
| Application Service (`apps/backend`) | `4001` | `parikshahub` | `/api/*` |
| Exam Operations Service (`apps/exam-operations-service`) | `4002` | `exam_ops_db` | `/api/ops/*` |
| Result Service (`apps/result-service`) | `4003` | `result_db` | `/api/results/*` |
| Notification Service (`apps/notification-service`) | `4004` | `notification_db` | `/api/notifications/*` |
| PostgreSQL 16 / Redis 7 / Silo S3 | `5432` / `6379` / `9000,9001` | Persistent volumes | Local infra |

## Technology Stack
- **Backend & Workers:** Node.js 22, Express, TypeScript, Prisma ORM, BullMQ, ioredis, Zod
- **Frontend:** React 19, Vite, TypeScript
- **Data & Messaging:** PostgreSQL 16, Redis 7 (AOF + `noeviction`), Silo S3 (`minio` SDK)
- **Testing & QA:** Vitest, Node `node:test`, custom scenario runner & load-test harness

## Prerequisites & Environment Setup
- Node.js `>= 20` (tested on Node `22`/`24`) and Docker Desktop with Compose v2.
- Copy environment defaults and configure secrets before running:
  ```bash
  cp .env.example .env
  ```
  Populate `JWT_SECRET`, `ADMIN_API_KEY`, and `PAYMENT_WEBHOOK_SECRET` in `.env` (`.env` is gitignored and never tracked).

## Local Execution Commands
Start all 15 services, workers, databases, gateway, Redis, Silo, and frontend:
```bash
docker compose up -d --build
```
Check container health:
```bash
docker compose ps --format "table {{.Name}}\t{{.State}}\t{{.Status}}"
```
Stop containers safely (preserving volumes and seeded `CCSE-2026`):
```bash
docker compose down
```
- **Frontend:** http://localhost:5173
- **API Gateway Health:** http://localhost:4000/gateway-health
- **Application Health:** http://localhost:4000/api/health
- **Silo Web Console / API:** http://localhost:9001 / http://localhost:9000

## Build, Test, Scenario Runner & Load Testing Commands
```bash
# Build all workspaces (contracts first if built individually)
npm run build --workspaces

# Run all unit tests across all workspaces
npm test --workspaces

# Run PostgreSQL + BullMQ + Silo integration suites per service (requires RUN_PG_TESTS=true)
# See docs/OPERATIONS_RUNBOOK.md and service package.json `test:pg` scripts

# Run all end-to-end assessment scenarios through the live API Gateway
npm run scenarios

# Run a single assessment scenario
npm run scenarios -- --scenario payment-duplicate
# Available IDs: payment-duplicate, centre-allocation, admit-card-recovery,
# answer-sheet-resumable, key-revision-rescoring, scoring-worker-crash-recovery,
# publication-and-notifications, unimplemented-gaps

# Run the reproducible HTTP load test (ramp-up -> steady-state -> ramp-down)
npm run load-test
```

## Documentation Index
- [docs/SOLUTION_ARCHITECTURE.md](docs/SOLUTION_ARCHITECTURE.md) — Service boundaries, outbox/consumer invariants, storage, gateway
- [docs/ASSESSMENT_COVERAGE.md](docs/ASSESSMENT_COVERAGE.md) — Assessment requirement & gap matrix
- [docs/EVENT_CATALOG.md](docs/EVENT_CATALOG.md) — Domain events (`v1`/`v2`), schema versioning & compatibility
- [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md) — Endpoint reference, auth & sample payloads
- [docs/OPENAPI_PHASE_I_J.yaml](docs/OPENAPI_PHASE_I_J.yaml) — OpenAPI 3.0.3 spec for Result Publication & Notifications
- [docs/OPERATIONS_RUNBOOK.md](docs/OPERATIONS_RUNBOOK.md) — Setup, migrations, worker recovery, DLQ replay & projection rebuild
- [docs/LOAD_TEST_REPORT.md](docs/LOAD_TEST_REPORT.md) — Measured local benchmarks, bottlenecks & 9-lakh scaling estimates
- [docs/H5_H6_LIFECYCLES.md](docs/H5_H6_LIFECYCLES.md) — Detailed H5/H6 answer-sheet & scoring workflows
- [docs/WALKTHROUGH_VIDEO_SCRIPT.md](docs/WALKTHROUGH_VIDEO_SCRIPT.md) — 3-minute evaluator walkthrough script

## Known Limitations
- **Simulated External Gateways:** Payments and SMS/Email deliveries use local HMAC-signed webhooks and deterministic simulators rather than paid third-party PSPs/carriers.
- **Unimplemented Assessment Items:** Full automated centre cancellation/reallocation workflow (partially in schema as `CANCELLED` allocation status, no cancel/reallocate endpoint) and day-of-exam late-attendance handling are not implemented.
- **Inline Notification Payloads & Binary OMR:** `ResultPublished.v2` carries inline `recipients` suitable for small/medium exam cohorts (9-lakh scale requires chunked fan-out); binary PDF/image OMR sheets without extracted JSON responses route to `MANUAL_REVIEW_REQUIRED`.
