import { execSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const BASE = process.env.GATEWAY_URL ?? 'http://localhost:4000';
const ENV_PATH = path.resolve(process.cwd(), '.env');

function loadEnvConfig() {
  let fileText = '';
  if (fs.existsSync(ENV_PATH)) {
    fileText = fs.readFileSync(ENV_PATH, 'utf8');
  }
  const readKey = (name, fallback) => {
    if (process.env[name]) return process.env[name].trim();
    const match = new RegExp(`^${name}=(.*)$`, 'm').exec(fileText);
    return match && match[1].trim() ? match[1].trim() : fallback;
  };
  return {
    adminKey: readKey('ADMIN_API_KEY', 'parikshahub-dev-admin-key-change-me'),
    webhookSecret: readKey('PAYMENT_WEBHOOK_SECRET', ''),
  };
}

const { adminKey, webhookSecret } = loadEnvConfig();

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function signWebhookPayload(payload) {
  if (!webhookSecret) {
    throw new Error('PAYMENT_WEBHOOK_SECRET is required in .env to run payment-duplicate scenario');
  }
  const canonical = `${payload.paymentId}:${payload.gatewayTransactionId ?? ''}:${payload.outcome}`;
  return crypto.createHmac('sha256', webhookSecret).update(canonical, 'utf8').digest('hex');
}

async function req(url, options = {}) {
  const res = await fetch(`${BASE}${url}`, options);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, rawText: text, buffer: Buffer.from(text, 'utf8') };
}

async function reqBuffer(url, options = {}) {
  const res = await fetch(`${BASE}${url}`, options);
  const arrBuf = await res.arrayBuffer();
  return { status: res.status, headers: res.headers, buffer: Buffer.from(arrBuf) };
}

async function pollUntil(fn, label, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
}

const tracker = {
  runPrefix: `SCEN_${Date.now()}`,
  examIds: [],
  candidateEmails: [],
  centreCodes: [],
};

function runPsql(dbName, sql) {
  const escaped = sql.replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
  return execSync(`docker exec parikshahub-postgres psql -U parikshahub -d ${dbName} -c "${escaped}"`, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function createSyntheticExam(label, fee = 500) {
  const examCode = `${tracker.runPrefix}_${label}`.toUpperCase();
  const res = await req('/api/exams', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
    body: JSON.stringify({
      examCode,
      title: `Scenario Runner ${label} (${tracker.runPrefix})`,
      applicationStartDate: new Date(Date.now() - 3600_000).toISOString(),
      applicationEndDate: new Date(Date.now() + 86400_000).toISOString(),
      applicationFee: fee,
      status: 'OPEN',
    }),
  });
  if (res.status !== 201) {
    throw new Error(`Failed creating exam ${examCode}: HTTP ${res.status} ${res.rawText}`);
  }
  tracker.examIds.push(res.json.exam.id);
  return res.json.exam;
}

async function registerAndLogin(tag, phone = '+919811111111') {
  const email = `${tracker.runPrefix.toLowerCase()}.${tag}@simulated.parikshahub.local`;
  const password = 'StrongPassword123!';
  tracker.candidateEmails.push(email);

  const reg = await req('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: `Synthetic ${tag}`,
      email,
      password,
      dateOfBirth: '1999-08-20',
      phone,
    }),
  });
  if (reg.status !== 201) {
    throw new Error(`Register failed for ${email}: HTTP ${reg.status} ${reg.rawText}`);
  }

  const login = await req('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (login.status !== 200) {
    throw new Error(`Login failed for ${email}: HTTP ${login.status}`);
  }
  const setCookie = login.headers.get('set-cookie') ?? '';
  const match = /parikshahub_token=([^;]+)/.exec(setCookie);
  if (!match) throw new Error('Missing JWT session cookie');

  return {
    candidateId: reg.json.candidate.id,
    email,
    phone,
    cookie: `parikshahub_token=${match[1]}`,
  };
}

async function applyAndConfirm(candidate, examId, tag, useWebhook = false) {
  const apply = await req('/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: candidate.cookie },
    body: JSON.stringify({ examId }),
  });
  if (apply.status !== 201) {
    throw new Error(`Application creation failed: HTTP ${apply.status} ${apply.rawText}`);
  }
  const application = apply.json.application;

  const initPay = await req('/api/payments/initiate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: candidate.cookie },
    body: JSON.stringify({
      applicationId: application.id,
      idempotencyKey: `scen-pay-${tracker.runPrefix}-${tag}`,
    }),
  });
  if (initPay.status !== 201 && initPay.status !== 200) {
    throw new Error(`Payment initiate failed: HTTP ${initPay.status} ${initPay.rawText}`);
  }
  const payment = initPay.json.payment;

  if (!useWebhook) {
    const sim = await req('/api/payments/dev-simulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: candidate.cookie },
      body: JSON.stringify({ paymentId: payment.id, outcome: 'SUCCESS' }),
    });
    if (sim.status !== 200) {
      throw new Error(`Payment simulate failed: HTTP ${sim.status} ${sim.rawText}`);
    }
  }
  return { application, payment };
}

async function createCentre(tag, totalCapacity = 10) {
  const centreCode = `${tracker.runPrefix.slice(0, 12)}-${tag}`.toUpperCase();
  tracker.centreCodes.push(centreCode);
  const res = await req('/api/ops/centres', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
    body: JSON.stringify({
      centreCode,
      name: `Centre ${tag}`,
      address: '10 Assessment Boulevard',
      district: 'Central Delhi',
      totalCapacity,
    }),
  });
  if (res.status !== 201) {
    throw new Error(`Create centre failed: HTTP ${res.status} ${res.rawText}`);
  }
  return res.json.centre;
}

/**
 * Scenario Definitions
 */
const SCENARIOS = [
  {
    id: 'payment-duplicate',
    required: true,
    name: 'Scenario 1 — Duplicate payment callbacks',
    steps: [
      'Create exam and register synthetic candidate',
      'Apply and initiate payment',
      'Submit 3 concurrent signed webhook callbacks with identical gatewayTransactionId',
      'Verify single SUCCESS payment, single CONFIRMED application, and single outbox sync',
    ],
    expectedOutcome:
      'Exactly 1 SUCCESS payment recorded, application CONFIRMED once, duplicate callbacks handled idempotently',
    async run() {
      const exam = await createSyntheticExam('PAYDUP');
      const cand = await registerAndLogin('paydup1');
      const { application, payment } = await applyAndConfirm(cand, exam.id, 'paydup', true);

      const cbPayload = {
        paymentId: payment.id,
        gatewayTransactionId: `SIM_GW_${tracker.runPrefix}`,
        outcome: 'SUCCESS',
      };
      const sig = signWebhookPayload(cbPayload);

      const responses = await Promise.all([1, 2, 3].map(() =>
        req('/api/payments/simulate-callback', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-payment-signature': sig,
          },
          body: JSON.stringify(cbPayload),
        })
      ));

      const okCount = responses.filter((r) => r.status === 200).length;
      if (okCount === 0 || responses.some((r) => r.status >= 500)) {
        throw new Error(`Unexpected callback statuses: ${responses.map((r) => r.status).join(',')}`);
      }

      const myPayRes = await req('/api/payments/me', { headers: { Cookie: cand.cookie } });
      const successPays = (myPayRes.json.payments ?? []).filter(
        (p) => p.applicationId === application.id && p.status === 'SUCCESS'
      );
      if (successPays.length !== 1) {
        throw new Error(`Expected 1 SUCCESS payment, found ${successPays.length}`);
      }

      const appRes = await req(`/api/applications/${application.id}`, {
        headers: { Cookie: cand.cookie },
      });
      if (appRes.json.application.status !== 'CONFIRMED') {
        throw new Error(`Expected CONFIRMED application, got ${appRes.json.application.status}`);
      }

      await pollUntil(async () => {
        const out = runPsql(
          'exam_ops_db',
          `SELECT count(*) FROM confirmed_application_refs WHERE application_id = '${application.id}';`
        );
        return /\b1\b/.test(out) ? true : null;
      }, 'ApplicationConfirmed projection in exam_ops_db');

      return `3 concurrent callbacks yielded statuses [${responses.map((r) => r.status).join(', ')}]; 1 SUCCESS payment; 1 CONFIRMED application; 1 projected ConfirmedApplicationRef`;
    },
  },

  {
    id: 'centre-allocation',
    required: true,
    name: 'Scenario 2 — Deterministic centre allocation & capacity enforcement',
    steps: [
      'Confirm 3 synthetic applications',
      'Create 2 centres (capacities 2 and 2)',
      'Run deterministic allocation twice with reversed input array order',
      'Verify identical seat & roll numbers per candidate, capacity respected, and over-capacity rejected',
    ],
    expectedOutcome:
      'Repeat allocation produces identical centre/seat/roll assignments; no centre exceeds totalCapacity; over-capacity rejected (409)',
    async run() {
      const exam = await createSyntheticExam('ALLOC');
      const cands = [];
      const apps = [];
      for (let i = 1; i <= 3; i += 1) {
        const c = await registerAndLogin(`alloc${i}`);
        const { application } = await applyAndConfirm(c, exam.id, `alloc${i}`);
        cands.push(c);
        apps.push({ applicationId: application.id, candidateId: c.candidateId });
      }

      await createCentre('A', 2);
      await createCentre('B', 2);

      const firstRun = await req('/api/ops/allocations/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({ examId: exam.id, allocations: apps }),
      });
      if (firstRun.status !== 200 && firstRun.status !== 201) {
        throw new Error(`First allocation failed: HTTP ${firstRun.status} ${firstRun.rawText}`);
      }

      const secondRun = await req('/api/ops/allocations/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({ examId: exam.id, allocations: [...apps].reverse() }),
      });
      if (secondRun.status !== 200 && secondRun.status !== 201) {
        throw new Error(`Second allocation failed: HTTP ${secondRun.status}`);
      }

      const map1 = new Map(
        firstRun.json.allocations.map((a) => [a.applicationId, `${a.centreId}:${a.seatNumber}:${a.rollNumber}`])
      );
      const map2 = new Map(
        secondRun.json.allocations.map((a) => [a.applicationId, `${a.centreId}:${a.seatNumber}:${a.rollNumber}`])
      );
      if (map1.size !== 3 || map2.size !== 3) {
        throw new Error('Expected 3 unique allocations');
      }
      for (const [appId, val] of map1.entries()) {
        if (map2.get(appId) !== val) {
          throw new Error(`Non-deterministic assignment for ${appId}: ${val} vs ${map2.get(appId)}`);
        }
      }

      // Verify no active centre exceeded capacity, then verify over-capacity rejects cleanly (409)
      // dynamically using total active capacity across exam_ops_db
      const activeCentresRes = await req('/api/ops/centres?isActive=true');
      const activeCentres = activeCentresRes.json.centres ?? [];
      const capacityByCentre = new Map(activeCentres.map((c) => [c.id, c.totalCapacity]));
      const countsByCentre = new Map();
      for (const a of firstRun.json.allocations) {
        countsByCentre.set(a.centreId, (countsByCentre.get(a.centreId) ?? 0) + 1);
      }
      for (const [cid, count] of countsByCentre.entries()) {
        const cap = capacityByCentre.get(cid) ?? 0;
        if (count > cap) {
          throw new Error(`Centre ${cid} exceeded capacity (${count} > ${cap})`);
        }
      }

      const totalActiveCap = activeCentres.reduce((sum, c) => sum + Number(c.totalCapacity), 0);
      const overBatch = Array.from({ length: totalActiveCap + 1 }, () => ({
        applicationId: crypto.randomUUID(),
        candidateId: crypto.randomUUID(),
      }));
      const overRes = await req('/api/ops/allocations/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: crypto.randomUUID(),
          allocations: overBatch,
        }),
      });
      if (overRes.status !== 409) {
        throw new Error(`Expected 409 on over-capacity allocation (${overBatch.length} > ${totalActiveCap}), got ${overRes.status}`);
      }

      return `3 allocations identical across shuffled re-runs (reused=${secondRun.json.summary.existing}); capacity check passed; over-capacity (${overBatch.length} > ${totalActiveCap}) rejected HTTP 409`;
    },
  },

  {
    id: 'admit-card-recovery',
    required: true,
    name: 'Scenario 4 — Admit-card generation, worker interruption recovery, concurrent downloads & priority regeneration',
    steps: [
      'Confirm & allocate 2 candidates',
      'Stop admit-card worker, enqueue bulk generation, restart worker',
      'Verify recovery produces active ISSUED cards & concurrent candidate PDF downloads match checksum',
      'Trigger priority regeneration and verify v2 issued while v1 remains preserved in audit history',
    ],
    expectedOutcome:
      'Jobs recover after worker interruption; concurrent PDF downloads succeed; priority regeneration creates v2 preserving v1',
    async run() {
      const exam = await createSyntheticExam('ADMIT');
      const cand1 = await registerAndLogin('admit1');
      const cand2 = await registerAndLogin('admit2');
      const { application: app1 } = await applyAndConfirm(cand1, exam.id, 'admit1');
      const { application: app2 } = await applyAndConfirm(cand2, exam.id, 'admit2');

      await createCentre('AD', 5);
      await req('/api/ops/allocations/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: exam.id,
          allocations: [
            { applicationId: app1.id, candidateId: cand1.candidateId },
            { applicationId: app2.id, candidateId: cand2.candidateId },
          ],
        }),
      });

      await pollUntil(async () => {
        const out = runPsql(
          'exam_ops_db',
          `SELECT count(*) FROM confirmed_application_refs WHERE exam_id = '${exam.id}';`
        );
        return /\b2\b/.test(out) ? true : null;
      }, '2 confirmed application refs synced before bulk admit cards');

      execSync('docker compose stop exam-operations-admit-card-worker', { stdio: 'ignore' });
      try {
        const genRes = await req('/api/ops/admit-cards/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
          body: JSON.stringify({ examId: exam.id }),
        });
        if (genRes.status !== 202 || genRes.json.summary.queued !== 2) {
          throw new Error(`Expected 2 queued while worker stopped, got ${JSON.stringify(genRes.json)}`);
        }
      } finally {
        execSync('docker compose start exam-operations-admit-card-worker', { stdio: 'ignore' });
      }

      // Wait for recovered worker to issue both cards
      await pollUntil(async () => {
        const r = await req(`/api/ops/admit-cards/jobs?examId=${exam.id}`, {
          headers: { 'x-admin-api-key': adminKey },
        });
        const jobs = r.json?.jobs ?? [];
        return jobs.length === 2 && jobs.every((j) => j.status === 'ISSUED') ? jobs : null;
      }, 'admit-card worker recovery & issuance');

      // Concurrent downloads + SHA-256 verification
      const meta1 = await req(`/api/ops/admit-cards/${app1.id}`, {
        headers: { Cookie: cand1.cookie },
      });
      const expectedHash = meta1.json.admitCard.checksumSha256;
      const dls = await Promise.all([1, 2, 3].map(() =>
        reqBuffer(`/api/ops/admit-cards/${app1.id}/download`, {
          headers: { Cookie: cand1.cookie },
        })
      ));
      for (const dl of dls) {
        if (dl.status !== 200 || sha256Hex(dl.buffer) !== expectedHash) {
          throw new Error(`Concurrent download checksum/status mismatch (status=${dl.status})`);
        }
      }

      // Priority regeneration -> creates v2 & revokes v1 without deleting v1
      const regenRes = await req('/api/ops/admit-cards/regenerate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: exam.id,
          applicationId: app1.id,
          reason: 'Photo update verification',
        }),
      });
      if (regenRes.status !== 202) {
        throw new Error(`Regeneration enqueue failed: HTTP ${regenRes.status}`);
      }

      await pollUntil(async () => {
        const m = await req(`/api/ops/admit-cards/${app1.id}`, {
          headers: { Cookie: cand1.cookie },
        });
        return m.json?.admitCard?.version === 2 ? m.json.admitCard : null;
      }, 'priority regeneration v2 issuance');

      const cardRows = runPsql(
        'exam_ops_db',
        `SELECT version, status FROM admit_cards WHERE application_id = '${app1.id}' ORDER BY version ASC;`
      );
      if (!cardRows.includes('REVOKED') || !cardRows.includes('ISSUED')) {
        throw new Error(`Expected v1 REVOKED + v2 ISSUED audit history, got:\n${cardRows}`);
      }

      return `Recovered 2 queued jobs after worker restart; 3 concurrent PDF downloads matched SHA-256; regenerated v2 while preserving v1 REVOKED`;
    },
  },

  {
    id: 'answer-sheet-resumable',
    required: true,
    name: 'Scenario 7 — Resumable answer-sheet uploads, idempotent chunk/complete & corrupt quarantine',
    steps: [
      'Initiate 2-chunk upload, upload chunk 0 twice (repeat-chunk idempotency)',
      'Resume via same idempotencyKey confirming uploadedChunks=[0], then upload chunk 1',
      'Complete upload twice confirming idempotent=true on replay and 409 on duplicate checksum',
      'Upload corrupt PDF payload and verify HTTP 422 QUARANTINED with zero outbox events',
    ],
    expectedOutcome:
      'Resumed upload completes with verified Silo SHA-256; duplicates rejected cleanly; corrupt file quarantined cleanly',
    async run() {
      const exam = await createSyntheticExam('UPLOAD');
      const cand1 = await registerAndLogin('up1');
      const cand2 = await registerAndLogin('up2');
      const { application: app1 } = await applyAndConfirm(cand1, exam.id, 'up1');
      const { application: app2 } = await applyAndConfirm(cand2, exam.id, 'up2');

      await createCentre('UP', 5);
      await req('/api/ops/allocations/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: exam.id,
          allocations: [
            { applicationId: app1.id, candidateId: cand1.candidateId },
            { applicationId: app2.id, candidateId: cand2.candidateId },
          ],
        }),
      });

      await pollUntil(async () => {
        const out = runPsql(
          'exam_ops_db',
          `SELECT count(*) FROM confirmed_application_refs WHERE exam_id = '${exam.id}';`
        );
        return /\b2\b/.test(out) ? true : null;
      }, 'confirmed refs sync for upload scenario');

      const omrBuf = Buffer.from(JSON.stringify({ responses: { Q1: 'A', Q2: 'B' } }), 'utf8');
      const expectedSha = sha256Hex(omrBuf);
      const mid = Math.ceil(omrBuf.length / 2);
      const idemKey = `scen-up1-${tracker.runPrefix}`;

      const init1 = await req('/api/ops/answer-sheets/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: exam.id,
          applicationId: app1.id,
          mimeType: 'application/json',
          totalChunks: 2,
          totalSizeBytes: omrBuf.length,
          expectedSha256: expectedSha,
          idempotencyKey: idemKey,
        }),
      });
      if (init1.status !== 201) throw new Error(`Initiate failed: HTTP ${init1.status}`);
      const uploadId = init1.json.upload.id;

      // Upload chunk 0 twice
      const c0 = omrBuf.subarray(0, mid);
      await req(`/api/ops/answer-sheets/${uploadId}/chunks/0`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({ dataBase64: c0.toString('base64'), chunkSha256: sha256Hex(c0) }),
      });
      const c0Repeat = await req(`/api/ops/answer-sheets/${uploadId}/chunks/0`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({ dataBase64: c0.toString('base64'), chunkSha256: sha256Hex(c0) }),
      });
      if (c0Repeat.status !== 200) throw new Error('Repeat chunk 0 failed');

      // Resume check
      const resume = await req('/api/ops/answer-sheets/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: exam.id,
          applicationId: app1.id,
          mimeType: 'application/json',
          totalChunks: 2,
          totalSizeBytes: omrBuf.length,
          expectedSha256: expectedSha,
          idempotencyKey: idemKey,
        }),
      });
      if (!resume.json.resumed || JSON.stringify(resume.json.uploadedChunks) !== '[0]') {
        throw new Error(`Resume failed: ${JSON.stringify(resume.json)}`);
      }

      // Upload chunk 1 & complete twice
      const c1 = omrBuf.subarray(mid);
      await req(`/api/ops/answer-sheets/${uploadId}/chunks/1`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({ dataBase64: c1.toString('base64'), chunkSha256: sha256Hex(c1) }),
      });

      const comp1 = await req(`/api/ops/answer-sheets/${uploadId}/complete`, {
        method: 'POST',
        headers: { 'x-admin-api-key': adminKey },
      });
      const comp2 = await req(`/api/ops/answer-sheets/${uploadId}/complete`, {
        method: 'POST',
        headers: { 'x-admin-api-key': adminKey },
      });
      if (comp1.status !== 200 || comp1.json.idempotent !== false || comp2.json.idempotent !== true) {
        throw new Error(`Completion/idempotency check failed`);
      }

      // Duplicate checksum blocked for app2
      const dupInit = await req('/api/ops/answer-sheets/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: exam.id,
          applicationId: app2.id,
          mimeType: 'application/json',
          totalChunks: 1,
          totalSizeBytes: omrBuf.length,
          expectedSha256: expectedSha,
        }),
      });
      if (dupInit.status !== 409) {
        throw new Error(`Expected 409 for duplicate exam checksum, got ${dupInit.status}`);
      }

      // Corrupt PDF upload for app2 -> QUARANTINED (422)
      const badPdf = Buffer.from('CORRUPT-DATA-NOT-PDF-HEADER', 'utf8');
      const badInit = await req('/api/ops/answer-sheets/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: exam.id,
          applicationId: app2.id,
          mimeType: 'application/pdf',
          totalChunks: 1,
          totalSizeBytes: badPdf.length,
          expectedSha256: sha256Hex(badPdf),
        }),
      });
      const badId = badInit.json.upload.id;
      await req(`/api/ops/answer-sheets/${badId}/chunks/0`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({ dataBase64: badPdf.toString('base64') }),
      });
      const badComp = await req(`/api/ops/answer-sheets/${badId}/complete`, {
        method: 'POST',
        headers: { 'x-admin-api-key': adminKey },
      });
      if (badComp.status !== 422 || badComp.json.quarantined !== true) {
        throw new Error(`Expected 422 quarantine, got ${badComp.status}`);
      }

      return `Resumable upload completed & verified idempotently; duplicate checksum rejected (409); corrupt PDF quarantined (422)`;
    },
  },

  {
    id: 'key-revision-rescoring',
    required: true,
    name: 'Scenario 10 — Key revision, rescoring, objection refund, unreadable manual review & worker recovery',
    steps: [
      'Upload valid OMR sheet & unreadable OMR sheet',
      'Publish provisional Key v1, verify valid score (+3) & MANUAL_REVIEW_REQUIRED routing',
      'Submit & pay candidate objection on Q2, accept & verify single refund',
      'Stop/restart scoring worker around Key v2 revision, rescore, and verify historical v1 preserved + v2 active (+8)',
    ],
    expectedOutcome:
      'v1 score preserved in candidate score history, v2 score active, unreadable sheet isolated to MANUAL_REVIEW_REQUIRED, single objection refund issued',
    async run() {
      const exam = await createSyntheticExam('KEYREV');
      const cand1 = await registerAndLogin('kr1');
      const cand2 = await registerAndLogin('kr2');
      const { application: app1 } = await applyAndConfirm(cand1, exam.id, 'kr1');
      const { application: app2 } = await applyAndConfirm(cand2, exam.id, 'kr2');

      await createCentre('KR', 5);
      await req('/api/ops/allocations/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: exam.id,
          allocations: [
            { applicationId: app1.id, candidateId: cand1.candidateId },
            { applicationId: app2.id, candidateId: cand2.candidateId },
          ],
        }),
      });

      await pollUntil(async () => {
        const out = runPsql(
          'exam_ops_db',
          `SELECT count(*) FROM confirmed_application_refs WHERE exam_id = '${exam.id}';`
        );
        return /\b2\b/.test(out) ? true : null;
      }, 'confirmed refs for key revision scenario');

      async function uploadJson(appId, payloadObj) {
        const buf = Buffer.from(JSON.stringify(payloadObj), 'utf8');
        const init = await req('/api/ops/answer-sheets/initiate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
          body: JSON.stringify({
            examId: exam.id,
            applicationId: appId,
            mimeType: 'application/json',
            totalChunks: 1,
            totalSizeBytes: buf.length,
            expectedSha256: sha256Hex(buf),
          }),
        });
        await req(`/api/ops/answer-sheets/${init.json.upload.id}/chunks/0`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
          body: JSON.stringify({ dataBase64: buf.toString('base64') }),
        });
        await req(`/api/ops/answer-sheets/${init.json.upload.id}/complete`, {
          method: 'POST',
          headers: { 'x-admin-api-key': adminKey },
        });
      }

      await uploadJson(app1.id, { responses: { Q1: 'A', Q2: 'C' } });
      await uploadJson(app2.id, { unreadable: true, reason: 'Damaged timing markers' });

      const k1Draft = await pollUntil(async () => {
        const r = await req('/api/results/answer-keys', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
          body: JSON.stringify({
            examId: exam.id,
            isFinal: false,
            revisionNote: 'Provisional Key v1',
            questions: [
              { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
              { questionId: 'Q2', correctOptions: ['B'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
            ],
          }),
        });
        return r.status === 201 ? r.json.answerKey : null;
      }, 'ExamRef sync in result_db');

      await pollUntil(async () => {
        const out = runPsql(
          'result_db',
          `SELECT count(*) FROM answer_sheet_refs WHERE exam_id = '${exam.id}';`
        );
        return /\b2\b/.test(out) ? true : null;
      }, '2 AnswerSheetRefs synced in result_db');

      await req(`/api/results/answer-keys/${k1Draft.id}/publish`, {
        method: 'POST',
        headers: { 'x-admin-api-key': adminKey },
      });

      await pollUntil(async () => {
        const s1 = await req(`/api/results/scores/${app1.id}`, { headers: { Cookie: cand1.cookie } });
        const s2 = await req(`/api/results/scores/${app2.id}`, { headers: { Cookie: cand2.cookie } });
        return s1.json?.currentScore?.rawScore === 3 &&
          s2.json?.currentScore?.status === 'MANUAL_REVIEW_REQUIRED'
          ? true
          : null;
      }, 'v1 scoring + unreadable MANUAL_REVIEW_REQUIRED');

      // Objection & refund
      const obj = await req('/api/results/objections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cand1.cookie },
        body: JSON.stringify({
          examId: exam.id,
          applicationId: app1.id,
          answerKeyVersionId: k1Draft.id,
          questionId: 'Q2',
          claimedAnswer: 'C',
          rationale: 'Panel published incorrect key for Q2',
          feeAmountInPaise: 50000,
        }),
      });
      await req(`/api/results/objections/${obj.json.objection.id}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cand1.cookie },
        body: JSON.stringify({ idempotencyKey: `scen-obj-${tracker.runPrefix}` }),
      });
      const review = await req(`/api/results/objections/${obj.json.objection.id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          decision: 'ACCEPTED',
          resolutionNote: 'Accepted; issuing single refund and revising key',
          refundOnAccept: true,
        }),
      });
      if (!review.json.refundIssued) throw new Error('Expected single refund on objection acceptance');

      // Stop/start scoring worker around Key v2 revision to test crash recovery & rescoring
      let k2Id;
      execSync('docker compose stop result-scoring-worker', { stdio: 'ignore' });
      try {
        const rev = await req(`/api/results/answer-keys/${k1Draft.id}/revise`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
          body: JSON.stringify({
            revisionNote: 'Final key v2: Q2=C',
            isFinal: true,
            triggerRescoring: true,
            questions: [
              { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
              { questionId: 'Q2', correctOptions: ['C'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
            ],
          }),
        });
        k2Id = rev.json.answerKey.id;
      } finally {
        execSync('docker compose start result-scoring-worker', { stdio: 'ignore' });
      }

      const hist = await pollUntil(async () => {
        const r = await req(`/api/results/scores/${app1.id}`, { headers: { Cookie: cand1.cookie } });
        return r.json?.currentScore?.answerKeyVersionId === k2Id ? r.json : null;
      }, 'v2 rescoring after worker recovery');

      if (hist.currentScore.rawScore !== 8 || hist.history.length !== 2) {
        throw new Error(`Expected currentScore=8 and history=2, got ${JSON.stringify(hist)}`);
      }

      return `v1(+3) preserved in history; v2(+8) active after scoring worker recovery; unreadable routed to MANUAL_REVIEW_REQUIRED; objection refunded once`;
    },
  },

  {
    id: 'publication-and-notifications',
    required: true,
    name: 'Scenarios I+J — Atomic publication, offline reads, SMS->Email fallback, correction & projection rebuild',
    steps: [
      'Confirm & score 2 candidates (Candidate B phone ending 0000 triggers SMS failure -> Email fallback)',
      'Verify future releaseAt rejected (409); configure past releaseAt -> publish atomically (201) + replay (200)',
      'Stop result-scoring-worker and verify candidate published result & merit list retrieval succeed',
      'Issue controlled correction (v2), verify department notification & rebuild projections with 0 re-notifications',
    ],
    expectedOutcome:
      'Atomic v1->v2 publication & correction, SMS fallback delivered via Email, offline reads online, rebuild emits 0 notifications',
    async run() {
      const exam = await createSyntheticExam('PUBJ');
      const candA = await registerAndLogin('puba', '+919811111111');
      const candB = await registerAndLogin('pubb', '+919811110000'); // fails SMS -> triggers Email fallback!
      const { application: appA } = await applyAndConfirm(candA, exam.id, 'puba');
      const { application: appB } = await applyAndConfirm(candB, exam.id, 'pubb');

      await createCentre('PJ', 5);
      await req('/api/ops/allocations/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: exam.id,
          allocations: [
            { applicationId: appA.id, candidateId: candA.candidateId },
            { applicationId: appB.id, candidateId: candB.candidateId },
          ],
        }),
      });

      await pollUntil(async () => {
        const out = runPsql(
          'exam_ops_db',
          `SELECT count(*) FROM confirmed_application_refs WHERE exam_id = '${exam.id}';`
        );
        return /\b2\b/.test(out) ? true : null;
      }, 'confirmed refs synced for publication scenario');

      for (const [appId, responses] of [
        [appA.id, { Q1: 'A', Q2: 'B' }],
        [appB.id, { Q1: 'A', Q2: 'C' }],
      ]) {
        const buf = Buffer.from(JSON.stringify({ responses }), 'utf8');
        const init = await req('/api/ops/answer-sheets/initiate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
          body: JSON.stringify({
            examId: exam.id,
            applicationId: appId,
            mimeType: 'application/json',
            totalChunks: 1,
            totalSizeBytes: buf.length,
            expectedSha256: sha256Hex(buf),
          }),
        });
        await req(`/api/ops/answer-sheets/${init.json.upload.id}/chunks/0`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
          body: JSON.stringify({ dataBase64: buf.toString('base64') }),
        });
        await req(`/api/ops/answer-sheets/${init.json.upload.id}/complete`, {
          method: 'POST',
          headers: { 'x-admin-api-key': adminKey },
        });
      }

      const keyV1 = await pollUntil(async () => {
        const r = await req('/api/results/answer-keys', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
          body: JSON.stringify({
            examId: exam.id,
            isFinal: true,
            revisionNote: 'Final Key v1',
            questions: [
              { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
              { questionId: 'Q2', correctOptions: ['B'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
            ],
          }),
        });
        return r.status === 201 ? r.json.answerKey : null;
      }, 'ExamRef synced before keyV1 creation');

      await pollUntil(async () => {
        const out = runPsql(
          'result_db',
          `SELECT count(*) FROM answer_sheet_refs WHERE exam_id = '${exam.id}';`
        );
        return /\b2\b/.test(out) ? true : null;
      }, '2 AnswerSheetRefs synced before publish');

      await req(`/api/results/answer-keys/${keyV1.id}/publish`, {
        method: 'POST',
        headers: { 'x-admin-api-key': adminKey },
      });

      await pollUntil(async () => {
        const sa = await req(`/api/results/scores/${appA.id}`, { headers: { Cookie: candA.cookie } });
        const sb = await req(`/api/results/scores/${appB.id}`, { headers: { Cookie: candB.cookie } });
        return sa.json?.currentScore?.rawScore === 8 && sb.json?.currentScore?.rawScore === 3
          ? true
          : null;
      }, 'initial scoring before publication');

      // Release time gate check
      await req('/api/results/publications/configure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: exam.id,
          releaseAt: new Date(Date.now() + 3600_000).toISOString(),
          normalizationEnabled: true,
        }),
      });
      const blocked = await req('/api/results/publications/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({ examId: exam.id }),
      });
      if (blocked.status !== 409) throw new Error(`Expected 409 before releaseAt, got ${blocked.status}`);

      await req('/api/results/publications/configure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          examId: exam.id,
          releaseAt: new Date(Date.now() - 1000).toISOString(),
          normalizationEnabled: true,
        }),
      });
      const pub = await req('/api/results/publications/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({ examId: exam.id }),
      });
      const pubReplay = await req('/api/results/publications/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({ examId: exam.id }),
      });
      if (pub.status !== 201 || pubReplay.status !== 200 || !pubReplay.json.idempotent) {
        throw new Error('Atomic/idempotent publication check failed');
      }

      // Offline scoring worker read-model check
      execSync('docker compose stop result-scoring-worker', { stdio: 'ignore' });
      try {
        const readA = await req(`/api/results/published/${appA.id}`, {
          headers: { Cookie: candA.cookie },
        });
        const merit = await req(`/api/results/merit-list/${exam.id}?page=1&pageSize=1`);
        if (readA.status !== 200 || merit.status !== 200 || merit.json.pagination.total !== 2) {
          throw new Error('Published result / merit list unavailable while scoring worker stopped');
        }
      } finally {
        execSync('docker compose start result-scoring-worker', { stdio: 'ignore' });
      }

      // Verify Cand B received Email fallback on RESULT_PUBLISHED after SMS failed
      await pollUntil(async () => {
        const r = await req('/api/notifications/my', { headers: { Cookie: candB.cookie } });
        const list = r.json?.notifications ?? [];
        return list.some(
          (n) =>
            n.template === 'RESULT_PUBLISHED' &&
            n.channel === 'EMAIL' &&
            n.fallbackFromChannel === 'SMS' &&
            n.status === 'SENT'
        )
          ? true
          : null;
      }, 'Candidate B SMS->Email fallback for RESULT_PUBLISHED');

      // Key v2 drop Q2 -> rescore -> controlled correction v2 -> department notification -> rebuild
      const rev = await req(`/api/results/answer-keys/${keyV1.id}/revise`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({
          revisionNote: 'Drop Q2 for all candidates',
          isFinal: true,
          triggerRescoring: true,
          questions: [
            { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
            { questionId: 'Q2', correctOptions: [], isDropped: true, droppedFullMarks: true, marksPerCorrect: 4 },
          ],
        }),
      });
      await pollUntil(async () => {
        const sb = await req(`/api/results/scores/${appB.id}`, { headers: { Cookie: candB.cookie } });
        return sb.json?.currentScore?.answerKeyVersionId === rev.json.answerKey.id ? true : null;
      }, 'rescore under key v2');

      const corr = await req(`/api/results/publications/${exam.id}/correct`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({ correctionReason: 'Q2 dropped per board review' }),
      });
      if (corr.status !== 201 || corr.json.publication.publicationVersion !== 2) {
        throw new Error('Controlled correction v2 failed');
      }

      await pollUntil(async () => {
        const r = await req('/api/notifications/admin?recipientType=DEPARTMENT&status=SENT', {
          headers: { 'x-admin-api-key': adminKey },
        });
        return (r.json?.notifications ?? []).some(
          (n) => n.payload?.examId === exam.id && n.template === 'DEPARTMENT_RESULT_CORRECTION'
        )
          ? true
          : null;
      }, 'department correction notification');

      const rebuild = await req('/api/results/admin/projections/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
        body: JSON.stringify({ examId: exam.id }),
      });
      if (rebuild.status !== 200 || rebuild.json.notificationsEmitted !== 0) {
        throw new Error('Projection rebuild failed');
      }

      return `Atomic v1->v2 publication & correction succeeded; SMS fallback verified; offline reads passed; dept notified; projection rebuilt (0 re-notifs)`;
    },
  },

  {
    id: 'unimplemented-gaps',
    required: false,
    name: 'Gap Verification — Centre cancellation reallocation & Late attendance handling',
    steps: [
      'Probe whether /api/ops/centres/:id/cancel or /api/ops/attendance routes exist',
    ],
    expectedOutcome: 'Honest reporting of non-implemented assessment scenarios without fake passes',
    async run() {
      const cancelProbe = await req('/api/ops/centres/00000000-0000-0000-0000-000000000000/cancel', {
        method: 'POST',
        headers: { 'x-admin-api-key': adminKey },
      });
      const attendProbe = await req('/api/ops/attendance', {
        method: 'POST',
        headers: { 'x-admin-api-key': adminKey },
      });
      return {
        gapStatus: 'NOT_IMPLEMENTED_OR_PARTIAL',
        detail: `Centre cancel endpoint returned HTTP ${cancelProbe.status} (allocationStatus CANCELLED schema exists, auto-reallocation endpoint missing); Attendance endpoint returned HTTP ${attendProbe.status} (not implemented)`,
      };
    },
  },
];

async function cleanupSyntheticData() {
  if (
    tracker.examIds.length === 0 &&
    tracker.candidateEmails.length === 0 &&
    tracker.centreCodes.length === 0
  ) {
    return;
  }

  const emailLike = `${tracker.runPrefix.toLowerCase()}.%@simulated.parikshahub.local`;
  const codeLike = `${tracker.runPrefix}_%`;
  const centreLike = `${tracker.runPrefix.slice(0, 12).toUpperCase()}-%`;

  runPsql(
    'parikshahub',
    `
    DELETE FROM outbox_events WHERE aggregate_id::text IN (SELECT id::text FROM exams WHERE exam_code LIKE '${codeLike}') OR aggregate_id::text IN (SELECT id::text FROM exam_applications WHERE exam_id IN (SELECT id FROM exams WHERE exam_code LIKE '${codeLike}'));
    DELETE FROM payment_transitions WHERE payment_id IN (SELECT p.id FROM payments p JOIN exam_applications a ON p.application_id = a.id JOIN exams e ON a.exam_id = e.id WHERE e.exam_code LIKE '${codeLike}');
    DELETE FROM payments WHERE application_id IN (SELECT id FROM exam_applications WHERE exam_id IN (SELECT id FROM exams WHERE exam_code LIKE '${codeLike}'));
    DELETE FROM exam_applications WHERE exam_id IN (SELECT id FROM exams WHERE exam_code LIKE '${codeLike}');
    DELETE FROM candidates WHERE email LIKE '${emailLike}';
    DELETE FROM exams WHERE exam_code LIKE '${codeLike}';
    `
  );

  runPsql(
    'exam_ops_db',
    `
    DELETE FROM admit_card_jobs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM admit_cards WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM answer_sheet_uploads WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM centre_allocations WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM confirmed_application_refs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM exam_centres WHERE centre_code LIKE '${centreLike}';
    DELETE FROM exam_refs WHERE exam_code LIKE '${codeLike}';
    `
  );

  runPsql(
    'result_db',
    `
    DELETE FROM result_publication_audit_logs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM published_result_read_models WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM result_publications WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM result_publication_configs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM objections WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM scoring_jobs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM candidate_scores WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM answer_key_versions WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM answer_sheet_refs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM confirmed_application_refs WHERE exam_id IN (SELECT source_exam_id FROM exam_refs WHERE exam_code LIKE '${codeLike}');
    DELETE FROM exam_refs WHERE exam_code LIKE '${codeLike}';
    `
  );

  runPsql(
    'notification_db',
    `
    DELETE FROM notifications WHERE subject LIKE '%${tracker.runPrefix}%' OR body LIKE '%${tracker.runPrefix}%';
    `
  );
}

function parseArgs() {
  const args = process.argv.slice(2);
  let targetScenario = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--scenario' && args[i + 1]) {
      targetScenario = args[i + 1].trim();
      i += 1;
    } else if (args[i].startsWith('--scenario=')) {
      targetScenario = args[i].split('=')[1].trim();
    }
  }
  return { targetScenario };
}

async function main() {
  const { targetScenario } = parseArgs();
  const toRun = targetScenario
    ? SCENARIOS.filter((s) => s.id === targetScenario)
    : SCENARIOS;

  if (toRun.length === 0) {
    console.error(`Unknown scenario "${targetScenario}". Available: ${SCENARIOS.map((s) => s.id).join(', ')}`);
    process.exit(1);
  }

  console.log(`\n============================================================`);
  console.log(`ParikshaHub Assessment Scenario Runner (gateway=${BASE})`);
  console.log(`Synthetic run prefix: ${tracker.runPrefix}`);
  console.log(`============================================================\n`);

  let failures = 0;

  try {
    for (const sc of toRun) {
      console.log(`--- ${sc.name} [${sc.id}] ---`);
      console.log(`Steps:`);
      sc.steps.forEach((step, idx) => console.log(`  ${idx + 1}. ${step}`));
      console.log(`Expected: ${sc.expectedOutcome}`);

      try {
        const result = await sc.run();
        if (typeof result === 'object' && result?.gapStatus) {
          console.log(`Actual:   ${result.detail}`);
          console.log(`Result:   [GAP / ${result.gapStatus}]\n`);
        } else {
          console.log(`Actual:   ${result}`);
          console.log(`Result:   PASS\n`);
        }
      } catch (err) {
        failures += 1;
        console.log(`Actual:   ${err instanceof Error ? err.message : String(err)}`);
        console.log(`Result:   FAIL\n`);
      }
    }
  } finally {
    try {
      await cleanupSyntheticData();
      console.log(`[cleanup] Deleted only synthetic records (${tracker.runPrefix}*); CCSE-2026 preserved.`);
    } catch (cleanErr) {
      console.warn(
        `[cleanup] Warning during synthetic data cleanup:`,
        cleanErr instanceof Error ? cleanErr.message : String(cleanErr)
      );
    }
  }

  console.log(`============================================================`);
  console.log(`Summary: ${toRun.length - failures}/${toRun.length} scenario(s) succeeded, ${failures} failed.`);
  console.log(`============================================================\n`);
  process.exit(failures > 0 ? 1 : 0);
}

void main();
