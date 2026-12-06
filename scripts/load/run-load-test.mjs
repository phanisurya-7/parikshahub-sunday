import { execSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const BASE = process.env.GATEWAY_URL ?? 'http://localhost:4000';
const ENV_PATH = path.resolve(process.cwd(), '.env');

function loadAdminKey() {
  if (process.env.ADMIN_API_KEY) return process.env.ADMIN_API_KEY.trim();
  if (fs.existsSync(ENV_PATH)) {
    const txt = fs.readFileSync(ENV_PATH, 'utf8');
    const m = /^ADMIN_API_KEY=(.+)$/m.exec(txt);
    if (m) return m[1].trim();
  }
  return 'parikshahub-dev-admin-key-change-me';
}

const adminKey = loadAdminKey();
const ts = Date.now();
const prefix = `LOADTEST_${ts}`;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function runPsql(dbName, sql) {
  const escaped = sql.replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
  return execSync(`docker exec parikshahub-postgres psql -U parikshahub -d ${dbName} -c "${escaped}"`, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function req(url, options = {}) {
  const start = performance.now();
  const res = await fetch(`${BASE}${url}`, options);
  const text = await res.text();
  const latencyMs = performance.now() - start;
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, latencyMs };
}

async function pollUntil(fn, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[idx] * 100) / 100;
}

function summarizeLatencies(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    count: sorted.length,
    min: sorted.length ? Math.round(sorted[0] * 100) / 100 : 0,
    avg: sorted.length ? Math.round((sum / sorted.length) * 100) / 100 : 0,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length ? Math.round(sorted[sorted.length - 1] * 100) / 100 : 0,
  };
}

async function setupSyntheticLoadFixture() {
  const examRes = await req('/api/exams', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
    body: JSON.stringify({
      examCode: prefix,
      title: `Load Test Benchmark Exam (${prefix})`,
      applicationStartDate: new Date(Date.now() - 3600_000).toISOString(),
      applicationEndDate: new Date(Date.now() + 86400_000).toISOString(),
      applicationFee: 500,
      status: 'OPEN',
    }),
  });
  if (examRes.status !== 201) throw new Error(`Create load exam failed: ${examRes.status}`);
  const examId = examRes.json.exam.id;

  const email = `${prefix.toLowerCase()}@simulated.parikshahub.local`;
  const password = 'LoadTestPassword123!';
  const reg = await req('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: `Load Fixture Candidate`,
      email,
      password,
      dateOfBirth: '1999-04-12',
      phone: '+919822222222',
    }),
  });
  const login = await req('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const cookie = `parikshahub_token=${/parikshahub_token=([^;]+)/.exec(login.headers.get('set-cookie'))[1]}`;
  const candidateId = reg.json.candidate.id;

  const apply = await req('/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ examId }),
  });
  const applicationId = apply.json.application.id;

  const payInit = await req('/api/payments/initiate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ applicationId, idempotencyKey: `lt-pay-${ts}` }),
  });
  await req('/api/payments/dev-simulate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ paymentId: payInit.json.payment.id, outcome: 'SUCCESS' }),
  });

  await req('/api/ops/centres', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
    body: JSON.stringify({
      centreCode: `LT-${ts}`,
      name: 'Load Test Centre',
      address: '1 Benchmark Way',
      district: 'Central Delhi',
      totalCapacity: 50,
    }),
  });
  await req('/api/ops/allocations/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
    body: JSON.stringify({ examId, allocations: [{ applicationId, candidateId }] }),
  });

  await pollUntil(async () => {
    const out = runPsql('exam_ops_db', `SELECT count(*) FROM confirmed_application_refs WHERE exam_id = '${examId}';`);
    const ex = runPsql('exam_ops_db', `SELECT count(*) FROM exam_refs WHERE source_exam_id = '${examId}';`);
    return /\b1\b/.test(out) && /\b1\b/.test(ex) ? true : null;
  }, 'confirmed ref & exam ref sync in exam_ops_db');

  await pollUntil(async () => {
    const ac = await req('/api/ops/admit-cards/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
      body: JSON.stringify({ examId }),
    });
    return ac.status === 202 && ac.json?.summary?.eligible === 1 ? ac.json : null;
  }, 'admit cards enqueue');

  await pollUntil(async () => {
    const r = await req(`/api/ops/admit-cards/${applicationId}`, { headers: { Cookie: cookie } });
    return r.status === 200 ? r.json : null;
  }, 'admit card issuance');

  const buf = Buffer.from(JSON.stringify({ responses: { Q1: 'A', Q2: 'B' } }), 'utf8');
  const initUp = await req('/api/ops/answer-sheets/initiate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
    body: JSON.stringify({
      examId,
      applicationId,
      mimeType: 'application/json',
      totalChunks: 1,
      totalSizeBytes: buf.length,
      expectedSha256: sha256(buf),
    }),
  });
  await req(`/api/ops/answer-sheets/${initUp.json.upload.id}/chunks/0`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
    body: JSON.stringify({ dataBase64: buf.toString('base64') }),
  });
  await req(`/api/ops/answer-sheets/${initUp.json.upload.id}/complete`, {
    method: 'POST',
    headers: { 'x-admin-api-key': adminKey },
  });

  const k1 = await pollUntil(async () => {
    const r = await req('/api/results/answer-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
      body: JSON.stringify({
        examId,
        isFinal: true,
        revisionNote: 'Load fixture final key',
        questions: [
          { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 5, negativeMarksPerWrong: 0 },
          { questionId: 'Q2', correctOptions: ['B'], marksPerCorrect: 5, negativeMarksPerWrong: 0 },
        ],
      }),
    });
    return r.status === 201 ? r.json.answerKey : null;
  }, 'ExamRef sync');

  await pollUntil(async () => {
    const out = runPsql('result_db', `SELECT count(*) FROM answer_sheet_refs WHERE exam_id = '${examId}';`);
    return /\b1\b/.test(out) ? true : null;
  }, 'AnswerSheetRef sync');

  await req(`/api/results/answer-keys/${k1.id}/publish`, {
    method: 'POST',
    headers: { 'x-admin-api-key': adminKey },
  });

  await pollUntil(async () => {
    const r = await req(`/api/results/scores/${applicationId}`, { headers: { Cookie: cookie } });
    return r.json?.currentScore?.rawScore === 10 ? true : null;
  }, 'scoring completion');

  await req('/api/results/publications/configure', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
    body: JSON.stringify({ examId, releaseAt: new Date(Date.now() - 1000).toISOString(), normalizationEnabled: true }),
  });
  await req('/api/results/publications/publish', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
    body: JSON.stringify({ examId }),
  });

  return { examId, applicationId, email, password, cookie };
}

function cleanupSyntheticLoadFixture() {
  const emailLike = `${prefix.toLowerCase()}@simulated.parikshahub.local`;
  runPsql(
    'parikshahub',
    `
    DELETE FROM outbox_events WHERE aggregate_id::text IN (SELECT id::text FROM exams WHERE exam_code = '${prefix}') OR aggregate_id::text IN (SELECT id::text FROM exam_applications WHERE exam_id IN (SELECT id FROM exams WHERE exam_code = '${prefix}'));
    DELETE FROM payment_transitions WHERE payment_id IN (SELECT p.id FROM payments p JOIN exam_applications a ON p.application_id = a.id JOIN exams e ON a.exam_id = e.id WHERE e.exam_code = '${prefix}');
    DELETE FROM payments WHERE application_id IN (SELECT id FROM exam_applications WHERE exam_id IN (SELECT id FROM exams WHERE exam_code = '${prefix}'));
    DELETE FROM exam_applications WHERE exam_id IN (SELECT id FROM exams WHERE exam_code = '${prefix}');
    DELETE FROM candidates WHERE email = '${emailLike}';
    DELETE FROM exams WHERE exam_code = '${prefix}';
    `
  );
  runPsql(
    'exam_ops_db',
    `
    DELETE FROM admit_card_jobs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM admit_cards WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM answer_sheet_uploads WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM centre_allocations WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM confirmed_application_refs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM exam_centres WHERE centre_code = 'LT-${ts}';
    DELETE FROM exam_refs WHERE exam_code = '${prefix}';
    `
  );
  runPsql(
    'result_db',
    `
    DELETE FROM result_publication_audit_logs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM published_result_read_models WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM result_publications WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM result_publication_configs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM scoring_jobs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM candidate_scores WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM answer_key_versions WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM answer_sheet_refs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM confirmed_application_refs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code = '${prefix}');
    DELETE FROM exam_refs WHERE exam_code = '${prefix}';
    `
  );
  runPsql(
    'notification_db',
    `DELETE FROM notifications WHERE subject LIKE '%${prefix}%' OR body LIKE '%${prefix}%';`
  );
}

async function runPhase({ name, durationMs, concurrency, buildOperation, statsMap, errorSamples }) {
  console.log(`\n[phase] ${name}: concurrency=${concurrency}, duration=${(durationMs / 1000).toFixed(1)}s`);
  const endTime = Date.now() + durationMs;
  const workers = Array.from({ length: concurrency }, async (_, workerIdx) => {
    let seq = 0;
    while (Date.now() < endTime) {
      const op = buildOperation(workerIdx, seq);
      seq += 1;
      const bucket = statsMap.get(op.name);
      try {
        const res = await req(op.url, op.options);
        bucket.latencies.push(res.latencyMs);
        if (res.status !== op.expectedStatus) {
          bucket.errors += 1;
          if (errorSamples.length < 10) errorSamples.push(`${op.name}:HTTP_${res.status}`);
        }
      } catch (err) {
        bucket.errors += 1;
        if (errorSamples.length < 10) {
          errorSamples.push(`${op.name}:${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  });
  await Promise.all(workers);
}

async function main() {
  const rampUpMs = Number(process.env.LOAD_RAMP_UP_MS ?? 4000);
  const steadyMs = Number(process.env.LOAD_STEADY_MS ?? 10000);
  const rampDownMs = Number(process.env.LOAD_RAMP_DOWN_MS ?? 3000);
  const steadyConcurrency = Number(process.env.LOAD_CONCURRENCY ?? 8);

  console.log(`=== ParikshaHub Reproducible Load Test Harness (${prefix}) ===`);
  console.log(`Gateway: ${BASE}`);

  let fixture = null;
  try {
    fixture = await setupSyntheticLoadFixture();
    console.log(`[setup] Ready (examId=${fixture.examId}, applicationId=${fixture.applicationId})`);

    const statsMap = new Map([
      ['auth_login', { latencies: [], errors: 0 }],
      ['auth_me', { latencies: [], errors: 0 }],
      ['exams_list', { latencies: [], errors: 0 }],
      ['applications_me', { latencies: [], errors: 0 }],
      ['admit_card_meta', { latencies: [], errors: 0 }],
      ['published_result', { latencies: [], errors: 0 }],
      ['merit_list_page', { latencies: [], errors: 0 }],
    ]);

    const errorSamples = [];
    const buildOperation = (workerIdx, seq) => {
      // Weighted realistic traffic: mostly read/session endpoints + 4% bcrypt login
      const slot = (workerIdx + seq) % 25;
      if (slot === 0) {
        return {
          name: 'auth_login',
          url: '/api/auth/login',
          expectedStatus: 200,
          options: {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: fixture.email, password: fixture.password }),
          },
        };
      }
      if (slot <= 4) {
        return {
          name: 'auth_me',
          url: '/api/auth/me',
          expectedStatus: 200,
          options: { headers: { Cookie: fixture.cookie } },
        };
      }
      if (slot <= 8) {
        return { name: 'exams_list', url: '/api/exams', expectedStatus: 200, options: {} };
      }
      if (slot <= 12) {
        return {
          name: 'applications_me',
          url: '/api/applications/me',
          expectedStatus: 200,
          options: { headers: { Cookie: fixture.cookie } },
        };
      }
      if (slot <= 16) {
        return {
          name: 'admit_card_meta',
          url: `/api/ops/admit-cards/${fixture.applicationId}`,
          expectedStatus: 200,
          options: { headers: { Cookie: fixture.cookie } },
        };
      }
      if (slot <= 20) {
        return {
          name: 'published_result',
          url: `/api/results/published/${fixture.applicationId}`,
          expectedStatus: 200,
          options: { headers: { Cookie: fixture.cookie } },
        };
      }
      return {
        name: 'merit_list_page',
        url: `/api/results/merit-list/${fixture.examId}?page=1&pageSize=10`,
        expectedStatus: 200,
        options: {},
      };
    };

    const wallStart = performance.now();
    await runPhase({
      name: 'Ramp-Up',
      durationMs: rampUpMs,
      concurrency: Math.max(2, Math.floor(steadyConcurrency / 2)),
      buildOperation,
      statsMap,
      errorSamples,
    });
    await runPhase({
      name: 'Steady-State',
      durationMs: steadyMs,
      concurrency: steadyConcurrency,
      buildOperation,
      statsMap,
      errorSamples,
    });
    await runPhase({
      name: 'Ramp-Down',
      durationMs: rampDownMs,
      concurrency: Math.max(2, Math.floor(steadyConcurrency / 4)),
      buildOperation,
      statsMap,
      errorSamples,
    });
    const wallSeconds = (performance.now() - wallStart) / 1000;

    let totalReqs = 0;
    let totalErrors = 0;
    const allReadLatencies = [];
    const perEndpoint = {};

    for (const [key, data] of statsMap.entries()) {
      const summary = summarizeLatencies(data.latencies);
      totalReqs += summary.count;
      totalErrors += data.errors;
      if (key !== 'auth_login') {
        allReadLatencies.push(...data.latencies);
      }
      perEndpoint[key] = { ...summary, errors: data.errors };
    }

    const overallThroughput = Math.round((totalReqs / wallSeconds) * 100) / 100;
    const errorRatePct = totalReqs > 0 ? Math.round((totalErrors / totalReqs) * 10000) / 100 : 0;
    const readSummary = summarizeLatencies(allReadLatencies);

    let dockerStats = '';
    try {
      dockerStats = execSync(
        'docker stats --no-stream --format "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}"',
        { encoding: 'utf8' }
      ).trim();
    } catch {
      dockerStats = 'unavailable';
    }

    // Thresholds (strict read p95 <= 250ms & errorRate <= 1%; login calibrated for single-container pure-JS bcryptjs cost=12)
    const passErrorRate = errorRatePct <= 1.0;
    const passReadP95 = readSummary.p95 <= 250;
    const passLoginP95 = (perEndpoint.auth_login?.p95 ?? 0) <= 4500;
    const allPassed = passErrorRate && passReadP95 && passLoginP95;

    console.log('\n=== Load Test Results ===');
    console.log(`Duration: ${wallSeconds.toFixed(2)}s | Total Requests: ${totalReqs} | Throughput: ${overallThroughput} req/s | Errors: ${totalErrors} (${errorRatePct}%)`);
    console.log(`Non-Login Read p50=${readSummary.p50}ms p95=${readSummary.p95}ms p99=${readSummary.p99}ms`);
    console.table(perEndpoint);
    console.log(`Thresholds: errorRate<=1% (${passErrorRate ? 'PASS' : 'FAIL'}), readP95<=250ms (${passReadP95 ? 'PASS' : 'FAIL'}), loginP95<=4500ms (${passLoginP95 ? 'PASS' : 'FAIL'})`);
    if (errorSamples.length > 0) {
      console.log(`Error Samples: ${errorSamples.join(', ')}`);
    }
    console.log(`\nContainer Resource Snapshot:\n${dockerStats}`);

    if (!allPassed) {
      process.exitCode = 1;
    }
  } finally {
    try {
      cleanupSyntheticLoadFixture();
      console.log(`\n[cleanup] Cleaned synthetic load fixture (${prefix}); CCSE-2026 preserved.`);
    } catch (cleanErr) {
      console.warn('[cleanup] Warning:', cleanErr instanceof Error ? cleanErr.message : String(cleanErr));
    }
  }
}

void main();
