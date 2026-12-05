import http from 'http';
import { AddressInfo } from 'net';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { ApplicationStatus, ExamStatus, PaymentStatus, Prisma } from '@prisma/client';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app } from '../app';
import { prisma } from '../config/prisma';
import { AUTH_COOKIE_NAME } from '../services/auth.service';
import { signCallbackPayload } from '../services/payment.service';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

describe.runIf(RUN_PG)('Payment Simulator PostgreSQL Integration Tests', () => {
  const ts = Date.now();
  let server: http.Server;
  let baseUrl: string;
  let candidateAId: string;
  let candidateBId: string;
  let examId: string;
  let applicationId1: string;
  let applicationId2: string;
  let cookieA: string;
  let cookieB: string;

  beforeAll(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || 'pg-test-jwt-secret-key-at-least-32-chars';
    process.env.PAYMENT_WEBHOOK_SECRET =
      process.env.PAYMENT_WEBHOOK_SECRET || 'pg-test-webhook-secret-32-chars';

    const passwordHash = await bcrypt.hash('TestPass123!', 10);

    const candA = await prisma.candidate.create({
      data: {
        fullName: 'PG Pay Candidate A',
        email: `pg.integ.a.${ts}@example.com`,
        passwordHash,
        dateOfBirth: new Date('2000-01-10T00:00:00.000Z'),
        phone: '+91 9876543210',
      },
    });
    const candB = await prisma.candidate.create({
      data: {
        fullName: 'PG Pay Candidate B',
        email: `pg.integ.b.${ts}@example.com`,
        passwordHash,
        dateOfBirth: new Date('2001-02-20T00:00:00.000Z'),
        phone: '+91 9876543211',
      },
    });
    candidateAId = candA.id;
    candidateBId = candB.id;

    const exam = await prisma.exam.create({
      data: {
        examCode: `PG-PAY-${ts}`,
        title: 'PG Integration Payment Exam',
        applicationStartDate: new Date(Date.now() - 3600_000),
        applicationEndDate: new Date(Date.now() + 86400_000),
        applicationFee: new Prisma.Decimal('850.00'),
        status: ExamStatus.OPEN,
      },
    });
    examId = exam.id;

    const app1 = await prisma.examApplication.create({
      data: {
        candidateId: candidateAId,
        examId,
        applicationNumber: `APP-PG-${ts}-1`,
        status: ApplicationStatus.DRAFT,
      },
    });
    const app2 = await prisma.examApplication.create({
      data: {
        candidateId: candidateBId,
        examId,
        applicationNumber: `APP-PG-${ts}-2`,
        status: ApplicationStatus.DRAFT,
      },
    });
    applicationId1 = app1.id;
    applicationId2 = app2.id;

    cookieA = `${AUTH_COOKIE_NAME}=${jwt.sign(
      { sub: candidateAId, email: candA.email },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    )}`;
    cookieB = `${AUTH_COOKIE_NAME}=${jwt.sign(
      { sub: candidateBId, email: candB.email },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    )}`;

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await prisma.outboxEvent.deleteMany({
      where: { aggregateId: { in: [applicationId1, applicationId2, examId].filter(Boolean) } },
    });
    await prisma.payment.deleteMany({
      where: { applicationId: { in: [applicationId1, applicationId2] } },
    });
    await prisma.examApplication.deleteMany({
      where: { id: { in: [applicationId1, applicationId2] } },
    });
    if (examId) {
      await prisma.exam.deleteMany({ where: { id: examId } });
    }
    await prisma.candidate.deleteMany({
      where: { id: { in: [candidateAId, candidateBId] } },
    });
    await prisma.$disconnect();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  });

  it('serializes concurrent payment initiations in PostgreSQL and prevents another candidate from paying', async () => {
    // Candidate B cannot initiate payment for Candidate A's application
    const forbidden = await fetch(`${baseUrl}/api/payments/initiate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieB },
      body: JSON.stringify({ applicationId: applicationId1 }),
    });
    expect(forbidden.status).toBe(403);

    // Concurrent initiation with shared idempotencyKey -> 1 created, 1 replayed
    const sharedKey = `pg-shared-key-${ts}`;
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/payments/initiate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieA },
        body: JSON.stringify({ applicationId: applicationId1, idempotencyKey: sharedKey }),
      }),
      fetch(`${baseUrl}/api/payments/initiate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieA },
        body: JSON.stringify({ applicationId: applicationId1, idempotencyKey: sharedKey }),
      }),
    ]);

    expect([r1.status, r2.status].sort()).toEqual([200, 201]);
    const b1 = await r1.json();
    const b2 = await r2.json();
    expect(b1.payment.id).toBe(b2.payment.id);
    expect(b1.payment.amount).toBe('850');

    // Concurrent initiation on application 2 without shared key -> 1 created (201), 1 rejected (409)
    const [c1, c2] = await Promise.all([
      fetch(`${baseUrl}/api/payments/initiate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieB },
        body: JSON.stringify({ applicationId: applicationId2 }),
      }),
      fetch(`${baseUrl}/api/payments/initiate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieB },
        body: JSON.stringify({ applicationId: applicationId2 }),
      }),
    ]);
    expect([c1.status, c2.status].sort()).toEqual([201, 409]);
  });

  it('records PaymentTransitions through TIMEOUT -> concurrent SUCCESS -> ignored out-of-order FAILED and enforces partial unique index', async () => {
    const listRes = await fetch(`${baseUrl}/api/payments/me`, {
      headers: { cookie: cookieA },
    });
    const listBody = await listRes.json();
    const paymentId = listBody.payments[0].id as string;

    // 1. Simulate TIMEOUT -> PROCESSING
    const timeoutPayload = { paymentId, outcome: 'TIMEOUT' as const };
    const timeoutRes = await fetch(`${baseUrl}/api/payments/simulate-callback`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-payment-signature': signCallbackPayload(timeoutPayload),
      },
      body: JSON.stringify(timeoutPayload),
    });
    expect(timeoutRes.status).toBe(200);
    const timeoutBody = await timeoutRes.json();
    expect(timeoutBody.payment.status).toBe('PROCESSING');

    // 2. Concurrent SUCCESS callbacks -> both 200, one idempotent=false and one idempotent=true
    const okPayload = {
      paymentId,
      gatewayTransactionId: `PG-SIM-OK-${ts}`,
      outcome: 'SUCCESS' as const,
    };
    const okSig = signCallbackPayload(okPayload);
    const [ok1, ok2] = await Promise.all([
      fetch(`${baseUrl}/api/payments/simulate-callback`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-payment-signature': okSig },
        body: JSON.stringify(okPayload),
      }).then(async (r) => ({ status: r.status, body: await r.json() })),
      fetch(`${baseUrl}/api/payments/simulate-callback`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-payment-signature': okSig },
        body: JSON.stringify(okPayload),
      }).then(async (r) => ({ status: r.status, body: await r.json() })),
    ]);
    expect([ok1.status, ok2.status]).toEqual([200, 200]);
    expect([ok1.body.idempotent, ok2.body.idempotent].sort()).toEqual([false, true]);

    // 3. Out-of-order FAILED callback after SUCCESS is safely ignored
    const failPayload = {
      paymentId,
      gatewayTransactionId: `PG-SIM-LATE-FAIL-${ts}`,
      outcome: 'FAILED' as const,
    };
    const failRes = await fetch(`${baseUrl}/api/payments/simulate-callback`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-payment-signature': signCallbackPayload(failPayload),
      },
      body: JSON.stringify(failPayload),
    });
    const failBody = await failRes.json();
    expect(failRes.status).toBe(200);
    expect(failBody.ignored).toBe(true);

    // 4. Verify transition trail & confirmed application in PostgreSQL
    const transitions = await prisma.paymentTransition.findMany({
      where: { paymentId },
      orderBy: { createdAt: 'asc' },
    });
    expect(transitions.map((t) => t.eventType)).toEqual([
      'PAYMENT_INITIATED',
      'CALLBACK_TIMEOUT',
      'CALLBACK_SUCCESS',
    ]);

    const appRow = await prisma.examApplication.findUnique({ where: { id: applicationId1 } });
    expect(appRow?.status).toBe(ApplicationStatus.CONFIRMED);

    // Exactly one ApplicationConfirmed outbox event exists for concurrent SUCCESS callbacks
    const outboxRows = await prisma.outboxEvent.findMany({
      where: { aggregateId: applicationId1, eventType: 'ApplicationConfirmed' },
    });
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0].status).toBe('PENDING');

    // 5. Partial unique index blocks inserting a second SUCCESS payment for the same application
    await expect(
      prisma.payment.create({
        data: {
          applicationId: applicationId1,
          amount: new Prisma.Decimal('850.00'),
          status: PaymentStatus.SUCCESS,
          gatewayTransactionId: `PG-DUP-INDEX-${ts}`,
          idempotencyKey: `pg-dup-index-${ts}`,
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});
