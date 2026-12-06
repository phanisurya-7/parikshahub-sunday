# ParikshaHub (Phase 1 Foundation)

## Tech Stack
- **Frontend:** React + Vite + TypeScript (`apps/frontend`)
- **Backend:** Node.js + Express + TypeScript (`apps/backend`)
- **Database:** PostgreSQL + Prisma ORM
- **Cache / Queue:** Redis + BullMQ
- **Object Storage:** Silo (`pgsty/silo:latest`) — local S3-compatible storage server (drop-in MinIO-compatible replacement)
- **Testing:** Vitest

## Local Object Storage (Silo)
Because `minio/minio:latest` is unavailable on Docker Hub, ParikshaHub uses **`pgsty/silo:latest`** as its local S3-compatible object storage server. Silo is drop-in compatible with the MinIO S3 API, `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` environment variables, ports `9000` (S3 API) and `9001` (Web Console), and the backend's `minio` SDK client.

## Quick Start (One Command)

```bash
docker compose up --build
```

Service URLs once running:
- **Frontend:** http://localhost:5173
- **Backend Health Endpoint:** http://localhost:4000/api/health
- **Silo Web Console:** http://localhost:9001
- **Silo S3 API:** http://localhost:9000

## Architecture & Phase Lifecycles
- **Services behind API Gateway (`:4000`):**
  - `apps/backend` (`:4001`, `/api/*`, `parikshahub` DB) — Auth, Exams Catalog, Applications, Payments, Outbox Relay
  - `apps/exam-operations-service` (`:4002`, `/api/ops/*`, `exam_ops_db`) — Centres, Deterministic Allocation, Admit Cards, Resumable Answer-Sheet Uploads & Quarantine
  - `apps/result-service` (`:4003`, `/api/results/*`, `result_db`) — Answer-Key Versioning, Scoring Worker, Objections, Refunds, Rescoring, **Result Publication & Merit Lists**
  - `apps/notification-service` (`:4004`, `/api/notifications/*`, `notification_db`) — Simulated **SMS/Email Notifications, Fallbacks, Department Notices & DLQ Replay**
- **Documentation:**
  - [docs/H5_H6_LIFECYCLES.md](docs/H5_H6_LIFECYCLES.md) — Answer-Sheet Upload, Scoring, Objections & Rescoring
  - [docs/PHASE_I_J_ARCHITECTURE.md](docs/PHASE_I_J_ARCHITECTURE.md) — Publication Eligibility, Merit Ranking, Notification Fallback, Runbook & Test Matrix
  - [docs/EVENT_CATALOG.md](docs/EVENT_CATALOG.md) — Domain Event Contracts, Schema Versioning (`v1`/`v2`) & Queue Routing
  - [docs/OPENAPI_PHASE_I_J.yaml](docs/OPENAPI_PHASE_I_J.yaml) — OpenAPI 3.0 Specification for Phase I & J Endpoints

Stop all containers:

```bash
docker compose down
```
