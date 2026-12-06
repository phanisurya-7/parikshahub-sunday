# ParikshaHub API Documentation

All external clients and automated tests communicate through the unified Nginx API Gateway at **`http://localhost:4000`**.

- **Authentication Modes:**
  - **Candidate Auth (`Cookie: parikshahub_token=<jwt>`):** HttpOnly JWT issued on `POST /api/auth/login`. Enforces strict ownership checks on applications, payments, admit-card downloads, scores, objections, published results, and candidate notifications.
  - **Admin Auth (`Header: x-admin-api-key: <ADMIN_API_KEY>`):** Verified via timing-safe comparison across admin exam, centre, allocation, admit card, answer-sheet, answer-key, publication, projection-rebuild, and DLQ endpoints.
- **Machine-Readable Spec:** See [docs/OPENAPI_PHASE_I_J.yaml](OPENAPI_PHASE_I_J.yaml) for Phase I & J OpenAPI 3.0.3 definitions.

---

## 1. Application Service (`/api/*` → `:4001`)
| Method & Path | Auth | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | DB + Redis + MinIO health status |
| `POST /api/auth/register` | Public | Register synthetic/real candidate (`bcrypt` hash; never returns `passwordHash`) |
| `POST /api/auth/login` | Public | Verify credentials and set `parikshahub_token` HttpOnly cookie |
| `GET /api/auth/me` | Candidate | Fetch authenticated candidate profile |
| `GET /api/exams` | Public | List `OPEN` examination catalog (includes seeded `CCSE-2026`) |
| `POST /api/exams` | Admin | Create/publish exam (`ExamCatalogUpserted.v1`) |
| `POST /api/applications` | Candidate | Create application for an `OPEN` exam |
| `GET /api/applications/me` | Candidate | List candidate's applications |
| `POST /api/payments/initiate` | Candidate | Server-authoritative fee calculation (`idempotencyKey`) |
| `POST /api/payments/simulate-callback` | HMAC Header | Verify `x-payment-signature` and confirm application + `ApplicationConfirmed.v1` |
| `POST /api/payments/dev-simulate` | Candidate (Non-Prod) | Local convenience trigger (disabled when `NODE_ENV=production`) |

**Sample Confirm Callback Request:**
```http
POST /api/payments/simulate-callback
x-payment-signature: <hmac-sha256(paymentId:gatewayTransactionId:SUCCESS)>
Content-Type: application/json

{
  "paymentId": "11111111-1111-4111-8111-111111111111",
  "gatewayTransactionId": "SIM_GW_1001",
  "outcome": "SUCCESS"
}
```

---

## 2. Exam Operations Service (`/api/ops/*` → `:4002`)
| Method & Path | Auth | Purpose |
| --- | --- | --- |
| `GET /api/ops/centres` | Public | List centres (`?district=...&isActive=true`) |
| `POST /api/ops/centres` | Admin | Create exam centre with positive integer capacity |
| `POST /api/ops/allocations/run` | Admin | Deterministic centre/seat/roll allocation |
| `POST /api/ops/admit-cards/generate` | Admin | Enqueue bulk admit-card generation jobs (priority `10`) |
| `POST /api/ops/admit-cards/regenerate` | Admin | Enqueue high-priority admit-card regeneration (priority `1`) |
| `GET /api/ops/admit-cards/jobs` | Admin | Inspect `QUEUED`/`PROCESSING`/`ISSUED`/`FAILED` job states |
| `GET /api/ops/admit-cards/:applicationId` | Candidate | Metadata + checksum (`downloadPath` without leaking S3 key) |
| `GET /api/ops/admit-cards/:applicationId/download` | Candidate | Stream SHA-256 verified PDF (`Cache-Control: private, no-store`) |
| `POST /api/ops/answer-sheets/initiate` | Admin | Initiate or resume upload (`uploadedChunks` returned on replay) |
| `PUT /api/ops/answer-sheets/:uploadId/chunks/:chunkIndex` | Admin | Stage Base64 chunk with optional `chunkSha256` |
| `POST /api/ops/answer-sheets/:uploadId/complete` | Admin | Verify checksum/headers; store immutable object or HTTP `422` quarantine |
| `POST /api/ops/answer-sheets/:uploadId/quarantine-review` | Admin | Record `APPROVED`/`REJECTED` manual review decision |

---

## 3. Result Service (`/api/results/*` → `:4003`)
| Method & Path | Auth | Purpose |
| --- | --- | --- |
| `POST /api/results/answer-keys` | Admin | Create `DRAFT` versioned answer key |
| `POST /api/results/answer-keys/:id/publish` | Admin | Publish key (`AnswerKeyPublished.v1`), supersede older published keys, enqueue scoring |
| `POST /api/results/answer-keys/:id/revise` | Admin | Create next key version, optionally publish & rescore while preserving old scores |
| `GET /api/results/answer-keys` | Public | List published/superseded answer key versions |
| `POST /api/results/rescore` | Admin | Trigger exam-wide or targeted application rescoring |
| `GET /api/results/scores/:applicationId` | Candidate | View current & preserved historical evaluation runs |
| `POST /api/results/objections` | Candidate | Challenge a question on a published key version |
| `POST /api/results/objections/:id/pay` | Candidate | Idempotent objection fee payment |
| `POST /api/results/objections/:id/review` | Admin | `UNDER_REVIEW` / `ACCEPTED` (at-most-once refund) / `REJECTED` |
| `POST /api/results/publications/configure` | Admin | Set `releaseAt`, scoring/normalization versions & normalization toggle |
| `GET /api/results/publications/:examId/eligibility` | Admin | Inspect 5 eligibility gates before publishing |
| `POST /api/results/publications/publish` | Admin | Atomically snapshot & publish results (`ResultPublished.v2`) |
| `POST /api/results/publications/:examId/correct` | Admin | Issue controlled correction version & trigger department notice |
| `GET /api/results/publications/:examId/history` | Admin | Inspect immutable publication snapshots and audit logs |
| `POST /api/results/admin/projections/rebuild` | Admin | Repeatable rebuild of `published_result_read_models` (0 notifications) |
| `GET /api/results/merit-list/:examId` | Public | Paginated active merit list (`?page=1&pageSize=20`) |
| `GET /api/results/published/my` | Candidate | List active traceable published results for caller |
| `GET /api/results/published/:applicationId` | Candidate | Retrieve published result traceable to sheet checksum, key, algorithm & publication versions |

**Sample Publication Request & Idempotent Response (`201` / `200`):**
```json
POST /api/results/publications/publish
x-admin-api-key: <ADMIN_API_KEY>
{ "examId": "11111111-1111-4111-8111-111111111111" }

// 201 Created (or 200 idempotent: true on replay)
{
  "message": "Exam results published atomically",
  "idempotent": false,
  "publication": {
    "id": "...",
    "publicationVersion": 1,
    "totalCandidates": 2,
    "isActive": true,
    "snapshotChecksum": "..."
  }
}
```

---

## 4. Notification Service (`/api/notifications/*` → `:4004`)
| Method & Path | Auth | Purpose |
| --- | --- | --- |
| `GET /api/notifications/my` | Candidate | View candidate's simulated SMS/Email notifications & attempts |
| `GET /api/notifications/admin` | Admin | Filter notifications (`?recipientType=DEPARTMENT&channel=EMAIL&status=SENT`) |
| `GET /api/notifications/admin/dead-letters` | Admin | List dead-lettered notifications (`?onlyUnresolved=true`) |
| `POST /api/notifications/admin/dead-letters/:id/retry` | Admin | Safely replay dead-letter item (`overrideRecipientAddress` optional; `409` if already `SENT`) |
