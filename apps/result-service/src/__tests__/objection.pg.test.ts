import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AnswerKeyStatus, ObjectionPaymentStatus, ObjectionStatus } from '../../generated/prisma';
import { app } from '../app';
import { prisma } from '../config/prisma';
import { redis } from '../config/redis';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

describe.runIf(RUN_PG)('Objection Workflow & Concurrent Single-Refund PG Integration Tests', () => {
  const ts = Date.now();
  const examId = crypto.randomUUID();
  const cand1 = crypto.randomUUID();
  const candOther = crypto.randomUUID();
  const app1 = crypto.randomUUID();
  const adminKey = `pg-obj-admin-${ts}`;
  const jwtSecret = `pg-obj-jwt-${ts}`;

  let keyVersionId: string;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    vi.stubEnv('ADMIN_API_KEY', adminKey);
    vi.stubEnv('JWT_SECRET', jwtSecret);

    await prisma.examRef.create({
      data: {
        sourceExamId: examId,
        examCode: `OBJ-${ts}`,
        title: `Objection Exam ${ts}`,
        status: 'OPEN',
      },
    });

    await prisma.confirmedApplicationRef.create({
      data: {
        applicationId: app1,
        applicationNumber: `APP-OBJ-${ts}`,
        candidateId: cand1,
        candidateFullName: 'Objection Candidate',
        examId,
        sourceEventId: crypto.randomUUID(),
        confirmedAt: new Date(),
      },
    });

    const key = await prisma.answerKeyVersion.create({
      data: {
        examId,
        version: 1,
        status: AnswerKeyStatus.PUBLISHED,
        publishedAt: new Date(),
        totalQuestions: 2,
        questions: [
          { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
          { questionId: 'Q2', correctOptions: ['B'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
        ],
      },
    });
    keyVersionId = key.id;

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await prisma.objection.deleteMany({ where: { examId } });
    await prisma.answerKeyVersion.deleteMany({ where: { examId } });
    await prisma.confirmedApplicationRef.deleteMany({ where: { examId } });
    await prisma.examRef.deleteMany({ where: { sourceExamId: examId } });
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
  });

  it('enforces ownership, idempotent fee payment, audit trail, and guarantees at-most-once refund under concurrent acceptance', async () => {
    const tokenOwner = jwt.sign({ sub: cand1 }, jwtSecret, { expiresIn: '1h' });
    const tokenOther = jwt.sign({ sub: candOther }, jwtSecret, { expiresIn: '1h' });

    // Non-owner attempt rejected 403
    const forbidRes = await fetch(`${baseUrl}/api/results/objections`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `parikshahub_token=${tokenOther}`,
      },
      body: JSON.stringify({
        examId,
        applicationId: app1,
        answerKeyVersionId: keyVersionId,
        questionId: 'Q2',
        claimedAnswer: 'C',
        rationale: 'Attempting unauthorized objection',
      }),
    });
    expect(forbidRes.status).toBe(403);

    // Owner creates objection on Q2 (fee = 50000 paise)
    const createRes = await fetch(`${baseUrl}/api/results/objections`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `parikshahub_token=${tokenOwner}`,
      },
      body: JSON.stringify({
        examId,
        applicationId: app1,
        answerKeyVersionId: keyVersionId,
        questionId: 'Q2',
        claimedAnswer: 'C',
        rationale: 'Option C matches NCERT Table 4.2 exact calculation',
        feeAmountInPaise: 50000,
      }),
    });
    expect(createRes.status).toBe(201);
    const { objection } = (await createRes.json()) as {
      objection: { id: string; status: string };
    };
    expect(objection.status).toBe(ObjectionStatus.SUBMITTED);

    // Idempotent fee payment (2 calls with same key -> only 1 PAID payment row)
    const payKey = `pay-obj-${ts}`;
    const [payRes1, payRes2] = await Promise.all([
      fetch(`${baseUrl}/api/results/objections/${objection.id}/pay`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `parikshahub_token=${tokenOwner}`,
        },
        body: JSON.stringify({ idempotencyKey: payKey }),
      }),
      fetch(`${baseUrl}/api/results/objections/${objection.id}/pay`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `parikshahub_token=${tokenOwner}`,
        },
        body: JSON.stringify({ idempotencyKey: payKey }),
      }),
    ]);
    expect([payRes1.status, payRes2.status].sort()).toEqual([200, 200]);

    // Scenario 10: Concurrent admin ACCEPT reviews race -> ONLY 1 succeeds (200) and ONLY 1 refund occurs!
    const concurrentReviews = await Promise.all(
      [1, 2, 3, 4].map((idx) =>
        fetch(`${baseUrl}/api/results/objections/${objection.id}/review`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-api-key': adminKey,
            'x-admin-actor': `reviewer-${idx}`,
          },
          body: JSON.stringify({
            decision: 'ACCEPTED',
            resolutionNote: 'Panel confirmed option C is correct; refund objection fee',
            refundOnAccept: true,
          }),
        })
      )
    );

    const statuses = concurrentReviews.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409, 409, 409]);

    const winnerIdx = concurrentReviews.findIndex((r) => r.status === 200);
    const winnerBody = (await concurrentReviews[winnerIdx].json()) as {
      refundIssued: boolean;
      refundedPaymentId: string;
    };
    expect(winnerBody.refundIssued).toBe(true);
    expect(winnerBody.refundedPaymentId).toBeTruthy();

    // Verify strictly 1 payment in REFUNDED status and clean audit trail (1 FEE_REFUNDED entry)
    const payments = await prisma.objectionPayment.findMany({
      where: { objectionId: objection.id },
    });
    expect(payments.length).toBe(1);
    expect(payments[0].status).toBe(ObjectionPaymentStatus.REFUNDED);

    const refundAudits = await prisma.objectionAuditLog.count({
      where: { objectionId: objection.id, action: 'FEE_REFUNDED' },
    });
    expect(refundAudits).toBe(1);
  });
});
