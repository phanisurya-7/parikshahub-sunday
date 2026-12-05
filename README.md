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

Stop all containers:

```bash
docker compose down
```
