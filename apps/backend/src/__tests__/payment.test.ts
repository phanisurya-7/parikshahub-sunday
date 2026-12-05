import http from 'http';
import { Socket } from 'net';
import jwt from 'jsonwebtoken';
import { ApplicationStatus, ExamStatus, PaymentStatus, Prisma } from '@prisma/client';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { app } from '../app';
import { prisma } from '../config/prisma';
import { AUTH_COOKIE_NAME } from '../services/auth.service';
import { signCallbackPayload } from '../services/payment.service';

interface TestResponse {
  statusCode: number;
  body: any;
}

function invokeApp(
  method: 'GET' | 'POST',
  path: string,
  options?: {
    body?: Record<string, unknown>;
    cookie?: string;
    headers?: Record<string, string>;
  }
): Promise<TestResponse> {
  const socket = new Socket();
  const req = new http.IncomingMessage(socket);
  const headers: http.IncomingHttpHeaders = {
    host: 'localhost',
    ...(options?.headers ?? {}),
  };

  if (options?.cookie) {
    headers.cookie = options.cookie;
  }

  req.method = method;
  req.url = path;

  if (options?.body !== undefined) {
    const rawBody = JSON.stringify(options.body);
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(rawBody));
    req.headers = headers;
    req.push(rawBody);
    req.push(null);
  } else {
    req.headers = headers;
    req.push(null);
  }

  const res = new http.ServerResponse(req);
  const chunks: Buffer[] = [];

  res.write = ((chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return true;
  }) as typeof res.write;

  return new Promise((resolve, reject) => {
    res.end = ((chunk?: Buffer | string) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({ statusCode: res.statusCode, body: JSON.parse(raw) });
      } catch (err) {
        reject(err);
      }
      return res;
    }) as typeof res.end;

    app(req, res);
  });
}

const TEST_JWT_SECRET = 'vitest-only-jwt-secret-at-least-32-chars';
const TEST_WEBHOOK_SECRET = 'vitest-only-webhook-secret-32-chars';
const CANDIDATE_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CANDIDATE_B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const EXAM_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const APPLICATION_ID = '11111111-2222-4333-8444-555555555555';
const PAYMENT_ID_1 = '99999999-1111-4111-8111-111111111111';
const PAYMENT_ID_2 = '99999999-2222-4222-8222-222222222222';

/**
 * Stateful in-memory transaction mock with an async row-lock queue
 * so concurrent initiation & callback tests exercise transaction serialization.
 */
function setupInMemoryPaymentStore(options?: {
  initialAppStatus?: ApplicationStatus;
  examStatus?: ExamStatus;
  examEndDate?: Date;
}) {
  const now = new Date();
  const application = {
    id: APPLICATION_ID,
    candidateId: CANDIDATE_A_ID,
    examId: EXAM_ID,
    applicationNumber: 'APP-2026-TEST0001',
    status: options?.initialAppStatus ?? ApplicationStatus.DRAFT,
    candidate: {
      fullName: 'Candidate A',
      dateOfBirth: new Date('1999-05-15T00:00:00.000Z'),
    },
    exam: {
      id: EXAM_ID,
      examCode: 'GATE-CS-2026',
      title: 'GATE Computer Science 2026',
      applicationFee: new Prisma.Decimal('1500.00'),
      status: options?.examStatus ?? ExamStatus.OPEN,
      applicationEndDate: options?.examEndDate ?? new Date(Date.now() + 7 * 86400_000),
    },
  };

  const payments: any[] = [];
  const outboxEvents: any[] = [];
  let lockChain = Promise.resolve();
  let transitionSeq = 1;

  const buildPaymentView = (p: any) => ({
    ...p,
    application: {
      id: application.id,
      candidateId: application.candidateId,
      examId: application.examId,
      applicationNumber: application.applicationNumber,
      status: application.status,
      exam: {
        id: application.exam.id,
        examCode: application.exam.examCode,
        title: application.exam.title,
        applicationFee: application.exam.applicationFee,
      },
    },
    transitions: [...p.transitions],
  });

  vi.spyOn(prisma.payment, 'findUnique').mockImplementation(((args: any) => {
    const found = payments.find((p) => p.id === args.where.id);
    return Promise.resolve(found ? buildPaymentView(found) : null) as any;
  }) as any);

  vi.spyOn(prisma.payment, 'findMany').mockImplementation(((args: any) => {
    const candidateId = args?.where?.application?.candidateId;
    const filtered = candidateId
      ? payments.filter(() => application.candidateId === candidateId)
      : payments;
    return Promise.resolve(filtered.map(buildPaymentView)) as any;
  }) as any);

  vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) => {
    let releaseLock!: () => void;
    const prev = lockChain;
    lockChain = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    await prev;

    try {
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: application.id }]),
        examApplication: {
          findUnique: vi.fn(({ where }: any) =>
            Promise.resolve(where.id === application.id ? { ...application } : null)
          ),
          update: vi.fn(({ where, data }: any) => {
            if (where.id === application.id) {
              application.status = data.status;
            }
            return Promise.resolve({ ...application });
          }),
        },
        payment: {
          findUnique: vi.fn(({ where }: any) => {
            const found = payments.find(
              (p) =>
                (where.id && p.id === where.id) ||
                (where.idempotencyKey && p.idempotencyKey === where.idempotencyKey)
            );
            return Promise.resolve(found ? buildPaymentView(found) : null);
          }),
          findFirst: vi.fn(({ where }: any) => {
            const found = payments.find((p) => {
              if (where.applicationId && p.applicationId !== where.applicationId) return false;
              if (where.id?.not && p.id === where.id.not) return false;
              if (where.status?.in) return where.status.in.includes(p.status);
              if (where.status) return p.status === where.status;
              return true;
            });
            return Promise.resolve(found ? buildPaymentView(found) : null);
          }),
          create: vi.fn(({ data }: any) => {
            const initialTransition = data.transitions?.create
              ? [
                  {
                    id: `tr-${transitionSeq++}`,
                    ...data.transitions.create,
                    gatewayTransactionId: null,
                    createdAt: new Date(),
                  },
                ]
              : [];
            const created = {
              id: payments.length === 0 ? PAYMENT_ID_1 : PAYMENT_ID_2,
              applicationId: data.applicationId,
              amount: data.amount,
              status: data.status,
              gatewayTransactionId: null,
              idempotencyKey: data.idempotencyKey,
              statusNote: data.statusNote ?? null,
              createdAt: now,
              updatedAt: now,
              transitions: initialTransition,
            };
            payments.push(created);
            return Promise.resolve(buildPaymentView(created));
          }),
          update: vi.fn(({ where, data }: any) => {
            const target = payments.find((p) => p.id === where.id);
            if (target) {
              const { transitions, ...rest } = data;
              Object.assign(target, rest, { updatedAt: new Date() });
              if (transitions?.create) {
                target.transitions.push({
                  id: `tr-${transitionSeq++}`,
                  ...transitions.create,
                  createdAt: new Date(),
                });
              }
            }
            return Promise.resolve(target ? buildPaymentView(target) : null);
          }),
        },
        outboxEvent: {
          create: vi.fn(({ data }: any) => {
            const created = { ...data, status: 'PENDING', attempts: 0 };
            outboxEvents.push(created);
            return Promise.resolve(created);
          }),
        },
      };

      return await fn(tx);
    } finally {
      releaseLock();
    }
  }) as any);

  return { application, payments, outboxEvents };
}

describe('Payment Simulator APIs (/api/payments, mocked Prisma)', () => {
  let originalJwtSecret: string | undefined;
  let originalWebhookSecret: string | undefined;
  let candidateACookie: string;
  let candidateBCookie: string;

  beforeAll(() => {
    originalJwtSecret = process.env.JWT_SECRET;
    originalWebhookSecret = process.env.PAYMENT_WEBHOOK_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.PAYMENT_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;

    candidateACookie = `${AUTH_COOKIE_NAME}=${jwt.sign(
      { sub: CANDIDATE_A_ID, email: 'a@example.com' },
      TEST_JWT_SECRET,
      { expiresIn: '1h' }
    )}`;
    candidateBCookie = `${AUTH_COOKIE_NAME}=${jwt.sign(
      { sub: CANDIDATE_B_ID, email: 'b@example.com' },
      TEST_JWT_SECRET,
      { expiresIn: '1h' }
    )}`;
  });

  afterAll(() => {
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;

    if (originalWebhookSecret === undefined) delete process.env.PAYMENT_WEBHOOK_SECRET;
    else process.env.PAYMENT_WEBHOOK_SECRET = originalWebhookSecret;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('initiates payment using Exam fee, records transitions, lists /me, and confirms application only after SUCCESS', async () => {
    const store = setupInMemoryPaymentStore({ initialAppStatus: ApplicationStatus.DRAFT });

    // Reject client-supplied amount
    const spoofedRes = await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID, amount: 1 },
    });
    expect(spoofedRes.statusCode).toBe(400);

    // Valid initiation
    const initRes = await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });
    expect(initRes.statusCode).toBe(201);
    expect(initRes.body.payment.amount).toBe('1500');
    expect(initRes.body.payment.status).toBe('PENDING');
    expect(initRes.body.payment.transitions).toHaveLength(1);
    expect(initRes.body.payment.transitions[0].eventType).toBe('PAYMENT_INITIATED');
    expect(store.application.status).toBe(ApplicationStatus.PAYMENT_PENDING);

    // Candidate can list and inspect their own payments
    const listRes = await invokeApp('GET', '/api/payments/me', { cookie: candidateACookie });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body.payments).toHaveLength(1);

    const getRes = await invokeApp('GET', `/api/payments/${PAYMENT_ID_1}`, {
      cookie: candidateACookie,
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.payment.id).toBe(PAYMENT_ID_1);

    // Verified SUCCESS callback confirms payment & application
    const callbackPayload = {
      paymentId: PAYMENT_ID_1,
      gatewayTransactionId: 'SIM-TXN-1001',
      outcome: 'SUCCESS' as const,
    };
    const cbRes = await invokeApp('POST', '/api/payments/simulate-callback', {
      headers: { 'x-payment-signature': signCallbackPayload(callbackPayload) },
      body: callbackPayload,
    });

    expect(cbRes.statusCode).toBe(200);
    expect(cbRes.body.idempotent).toBe(false);
    expect(cbRes.body.payment.status).toBe('SUCCESS');
    expect(cbRes.body.payment.gatewayTransactionId).toBe('SIM-TXN-1001');
    expect(cbRes.body.payment.application.status).toBe('CONFIRMED');
    expect(cbRes.body.payment.transitions).toHaveLength(2);
    expect(cbRes.body.payment.transitions[1].eventType).toBe('CALLBACK_SUCCESS');
    expect(store.application.status).toBe(ApplicationStatus.CONFIRMED);
  });

  it('rejects payment initiation for closed or expired examinations', async () => {
    setupInMemoryPaymentStore({
      initialAppStatus: ApplicationStatus.DRAFT,
      examStatus: ExamStatus.CLOSED,
    });

    const res = await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('no longer open');
  });

  it('handles FAILED payment without confirming application and allows retry', async () => {
    const store = setupInMemoryPaymentStore({ initialAppStatus: ApplicationStatus.DRAFT });

    const initRes = await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });
    expect(initRes.statusCode).toBe(201);

    const failPayload = {
      paymentId: PAYMENT_ID_1,
      gatewayTransactionId: 'SIM-FAIL-1',
      outcome: 'FAILED' as const,
    };
    const failRes = await invokeApp('POST', '/api/payments/simulate-callback', {
      headers: { 'x-payment-signature': signCallbackPayload(failPayload) },
      body: failPayload,
    });

    expect(failRes.statusCode).toBe(200);
    expect(failRes.body.payment.status).toBe('FAILED');
    expect(store.application.status).toBe(ApplicationStatus.DRAFT);

    // Out-of-order TIMEOUT arriving after FAILED is ignored
    const lateTimeout = { paymentId: PAYMENT_ID_1, outcome: 'TIMEOUT' as const };
    const lateTimeoutRes = await invokeApp('POST', '/api/payments/simulate-callback', {
      headers: { 'x-payment-signature': signCallbackPayload(lateTimeout) },
      body: lateTimeout,
    });
    expect(lateTimeoutRes.statusCode).toBe(200);
    expect(lateTimeoutRes.body.ignored).toBe(true);
    expect(lateTimeoutRes.body.payment.status).toBe('FAILED');

    // Candidate can retry after failure
    const retryRes = await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });
    expect(retryRes.statusCode).toBe(201);
    expect(retryRes.body.payment.id).toBe(PAYMENT_ID_2);
  });

  it('treats TIMEOUT as uncertain PROCESSING state (not FAILED) and allows late SUCCESS resolution', async () => {
    const store = setupInMemoryPaymentStore({ initialAppStatus: ApplicationStatus.DRAFT });

    await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });

    const timeoutPayload = {
      paymentId: PAYMENT_ID_1,
      outcome: 'TIMEOUT' as const,
    };
    const timeoutRes = await invokeApp('POST', '/api/payments/simulate-callback', {
      headers: { 'x-payment-signature': signCallbackPayload(timeoutPayload) },
      body: timeoutPayload,
    });

    expect(timeoutRes.statusCode).toBe(200);
    expect(timeoutRes.body.payment.status).toBe('PROCESSING');
    expect(timeoutRes.body.payment.statusNote).toContain('uncertain');
    expect(store.application.status).toBe(ApplicationStatus.PAYMENT_PENDING);

    // Late SUCCESS callback resolves the uncertain PROCESSING payment
    const lateSuccessPayload = {
      paymentId: PAYMENT_ID_1,
      gatewayTransactionId: 'SIM-LATE-OK-1',
      outcome: 'SUCCESS' as const,
    };
    const lateSuccessRes = await invokeApp('POST', '/api/payments/simulate-callback', {
      headers: { 'x-payment-signature': signCallbackPayload(lateSuccessPayload) },
      body: lateSuccessPayload,
    });

    expect(lateSuccessRes.statusCode).toBe(200);
    expect(lateSuccessRes.body.payment.status).toBe('SUCCESS');
    expect(lateSuccessRes.body.payment.transitions.map((t: any) => t.eventType)).toEqual([
      'PAYMENT_INITIATED',
      'CALLBACK_TIMEOUT',
      'CALLBACK_SUCCESS',
    ]);
    expect(store.application.status).toBe(ApplicationStatus.CONFIRMED);
  });

  it('handles duplicate and concurrent payment initiations safely', async () => {
    const store = setupInMemoryPaymentStore({ initialAppStatus: ApplicationStatus.DRAFT });
    const idempotencyKey = 'client-idem-key-12345';

    // Concurrent initiation with identical idempotencyKey -> 1 created (201), 1 replayed (200)
    const [r1, r2] = await Promise.all([
      invokeApp('POST', '/api/payments/initiate', {
        cookie: candidateACookie,
        body: { applicationId: APPLICATION_ID, idempotencyKey },
      }),
      invokeApp('POST', '/api/payments/initiate', {
        cookie: candidateACookie,
        body: { applicationId: APPLICATION_ID, idempotencyKey },
      }),
    ]);

    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 201]);
    expect(r1.body.payment.id).toBe(r2.body.payment.id);
    expect(store.payments).toHaveLength(1);

    // New initiation without matching key while PENDING -> 409 Conflict
    const conflict = await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });
    expect(conflict.statusCode).toBe(409);
  });

  it('handles concurrent initiations without shared idempotencyKey by allowing only one active payment', async () => {
    const store = setupInMemoryPaymentStore({ initialAppStatus: ApplicationStatus.DRAFT });

    const [r1, r2] = await Promise.all([
      invokeApp('POST', '/api/payments/initiate', {
        cookie: candidateACookie,
        body: { applicationId: APPLICATION_ID },
      }),
      invokeApp('POST', '/api/payments/initiate', {
        cookie: candidateACookie,
        body: { applicationId: APPLICATION_ID },
      }),
    ]);

    expect([r1.statusCode, r2.statusCode].sort()).toEqual([201, 409]);
    expect(store.payments).toHaveLength(1);
  });

  it('makes duplicate SUCCESS and out-of-order FAILED callbacks idempotent without mutating confirmed payment', async () => {
    const store = setupInMemoryPaymentStore({ initialAppStatus: ApplicationStatus.DRAFT });

    await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });

    const successPayload = {
      paymentId: PAYMENT_ID_1,
      gatewayTransactionId: 'SIM-TXN-2001',
      outcome: 'SUCCESS' as const,
    };
    const sigSuccess = signCallbackPayload(successPayload);

    const firstCb = await invokeApp('POST', '/api/payments/simulate-callback', {
      headers: { 'x-payment-signature': sigSuccess },
      body: successPayload,
    });
    expect(firstCb.statusCode).toBe(200);
    expect(firstCb.body.idempotent).toBe(false);

    // Duplicate SUCCESS callback
    const dupCb = await invokeApp('POST', '/api/payments/simulate-callback', {
      headers: { 'x-payment-signature': sigSuccess },
      body: successPayload,
    });
    expect(dupCb.statusCode).toBe(200);
    expect(dupCb.body.idempotent).toBe(true);
    expect(dupCb.body.payment.status).toBe('SUCCESS');

    // Out-of-order FAILED callback arriving after SUCCESS must be safely ignored
    const lateFailPayload = {
      paymentId: PAYMENT_ID_1,
      gatewayTransactionId: 'SIM-LATE-FAIL',
      outcome: 'FAILED' as const,
    };
    const lateFailCb = await invokeApp('POST', '/api/payments/simulate-callback', {
      headers: { 'x-payment-signature': signCallbackPayload(lateFailPayload) },
      body: lateFailPayload,
    });
    expect(lateFailCb.statusCode).toBe(200);
    expect(lateFailCb.body.idempotent).toBe(true);
    expect(lateFailCb.body.ignored).toBe(true);
    expect(lateFailCb.body.payment.status).toBe('SUCCESS');
    expect(store.application.status).toBe(ApplicationStatus.CONFIRMED);
    expect(store.payments).toHaveLength(1);
  });

  it('serializes concurrent callbacks safely without confirming twice', async () => {
    const store = setupInMemoryPaymentStore({ initialAppStatus: ApplicationStatus.DRAFT });

    await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });

    const payload = {
      paymentId: PAYMENT_ID_1,
      gatewayTransactionId: 'SIM-CONCURRENT-1',
      outcome: 'SUCCESS' as const,
    };
    const sig = signCallbackPayload(payload);

    const [res1, res2] = await Promise.all([
      invokeApp('POST', '/api/payments/simulate-callback', {
        headers: { 'x-payment-signature': sig },
        body: payload,
      }),
      invokeApp('POST', '/api/payments/simulate-callback', {
        headers: { 'x-payment-signature': sig },
        body: payload,
      }),
    ]);

    expect(res1.statusCode).toBe(200);
    expect(res2.statusCode).toBe(200);
    expect([res1.body.idempotent, res2.body.idempotent].sort()).toEqual([false, true]);
    expect(store.payments.filter((p) => p.status === PaymentStatus.SUCCESS)).toHaveLength(1);
    expect(store.application.status).toBe(ApplicationStatus.CONFIRMED);

    // Concurrent attempt on a second payment for the same application is blocked with 409
    store.payments.push({
      id: PAYMENT_ID_2,
      applicationId: APPLICATION_ID,
      amount: new Prisma.Decimal('1500.00'),
      status: PaymentStatus.PENDING,
      gatewayTransactionId: null,
      idempotencyKey: 'manual-second-attempt',
      statusNote: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      transitions: [],
    });
    const secondPayload = {
      paymentId: PAYMENT_ID_2,
      gatewayTransactionId: 'SIM-CONCURRENT-2',
      outcome: 'SUCCESS' as const,
    };
    const secondRes = await invokeApp('POST', '/api/payments/simulate-callback', {
      headers: { 'x-payment-signature': signCallbackPayload(secondPayload) },
      body: secondPayload,
    });
    expect(secondRes.statusCode).toBe(409);
  });

  it('rejects callbacks with missing or incorrect gateway signature', async () => {
    setupInMemoryPaymentStore({ initialAppStatus: ApplicationStatus.DRAFT });

    const payload = {
      paymentId: PAYMENT_ID_1,
      gatewayTransactionId: 'SIM-FORGED',
      outcome: 'SUCCESS' as const,
    };

    const missingSig = await invokeApp('POST', '/api/payments/simulate-callback', {
      body: payload,
    });
    expect(missingSig.statusCode).toBe(401);

    const badSig = await invokeApp('POST', '/api/payments/simulate-callback', {
      headers: { 'x-payment-signature': 'deadbeef0000' },
      body: payload,
    });
    expect(badSig.statusCode).toBe(403);
  });

  it('prevents a candidate from initiating or viewing payment for another candidate application', async () => {
    setupInMemoryPaymentStore({ initialAppStatus: ApplicationStatus.DRAFT });

    const otherInit = await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateBCookie,
      body: { applicationId: APPLICATION_ID },
    });
    expect(otherInit.statusCode).toBe(403);

    await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });

    const otherGet = await invokeApp('GET', `/api/payments/${PAYMENT_ID_1}`, {
      cookie: candidateBCookie,
    });
    expect(otherGet.statusCode).toBe(403);

    const unauthInit = await invokeApp('POST', '/api/payments/initiate', {
      body: { applicationId: APPLICATION_ID },
    });
    expect(unauthInit.statusCode).toBe(401);
  });

  it('allows authenticated owner to trigger dev-simulate in non-production and blocks production mode', async () => {
    const store = setupInMemoryPaymentStore({ initialAppStatus: ApplicationStatus.DRAFT });

    await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });

    // Candidate B cannot simulate Candidate A's payment
    const otherSim = await invokeApp('POST', '/api/payments/dev-simulate', {
      cookie: candidateBCookie,
      body: { paymentId: PAYMENT_ID_1, outcome: 'SUCCESS' },
    });
    expect(otherSim.statusCode).toBe(403);

    // Production mode blocks dev-simulate completely
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const prodRes = await invokeApp('POST', '/api/payments/dev-simulate', {
        cookie: candidateACookie,
        body: { paymentId: PAYMENT_ID_1, outcome: 'SUCCESS' },
      });
      expect(prodRes.statusCode).toBe(403);
      expect(prodRes.body.error).toContain('disabled in production');
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }

    // Valid local dev simulation signs server-side and confirms payment + application
    const okRes = await invokeApp('POST', '/api/payments/dev-simulate', {
      cookie: candidateACookie,
      body: { paymentId: PAYMENT_ID_1, outcome: 'SUCCESS' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.payment.status).toBe('SUCCESS');
    expect(okRes.body.payment.gatewayTransactionId).toMatch(/^SIM-DEV-/);
    expect(store.application.status).toBe(ApplicationStatus.CONFIRMED);
    expect(store.outboxEvents).toHaveLength(1);
    expect(store.outboxEvents[0].eventType).toBe('ApplicationConfirmed');
  });

  it('creates exactly one ApplicationConfirmed outbox event on SUCCESS and none on FAILED or duplicate callbacks', async () => {
    const store = setupInMemoryPaymentStore({ initialAppStatus: ApplicationStatus.DRAFT });

    await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });

    // Failed attempt does not emit ApplicationConfirmed
    const failPayload = {
      paymentId: PAYMENT_ID_1,
      gatewayTransactionId: 'GW-FAIL-OUTBOX',
      outcome: 'FAILED' as const,
    };
    const failRes = await invokeApp('POST', '/api/payments/simulate-callback', {
      headers: { 'x-payment-signature': signCallbackPayload(failPayload) },
      body: failPayload,
    });
    expect(failRes.statusCode).toBe(200);
    expect(store.outboxEvents).toHaveLength(0);

    // Second attempt succeeds
    await invokeApp('POST', '/api/payments/initiate', {
      cookie: candidateACookie,
      body: { applicationId: APPLICATION_ID },
    });

    const okPayload = {
      paymentId: PAYMENT_ID_2,
      gatewayTransactionId: 'GW-OK-OUTBOX',
      outcome: 'SUCCESS' as const,
    };
    const sig = signCallbackPayload(okPayload);

    const [firstOk, dupOk] = await Promise.all([
      invokeApp('POST', '/api/payments/simulate-callback', {
        headers: { 'x-payment-signature': sig },
        body: okPayload,
      }),
      invokeApp('POST', '/api/payments/simulate-callback', {
        headers: { 'x-payment-signature': sig },
        body: okPayload,
      }),
    ]);

    expect(firstOk.statusCode).toBe(200);
    expect(dupOk.statusCode).toBe(200);
    expect(store.outboxEvents).toHaveLength(1);
    expect(store.outboxEvents[0]).toMatchObject({
      aggregateType: 'ExamApplication',
      aggregateId: APPLICATION_ID,
      eventType: 'ApplicationConfirmed',
      eventVersion: 1,
    });
    expect(store.outboxEvents[0].payload.paymentId).toBe(PAYMENT_ID_2);
  });
});
