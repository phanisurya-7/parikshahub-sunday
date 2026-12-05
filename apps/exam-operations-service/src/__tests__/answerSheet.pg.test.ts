import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AnswerSheetUploadStatus,
  ManualReviewDecision,
  OutboxStatus,
} from '../../generated/prisma';
import { app } from '../app';
import { QUEUE_NAMES } from '../config/contracts';
import { getObjectBuffer, minioClient, MINIO_BUCKET } from '../config/minio';
import { prisma } from '../config/prisma';
import { redis } from '../config/redis';
import { BullMqQueueLike, OutboxRelay } from '../outbox/relay';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe.runIf(RUN_PG)('Answer-Sheet Upload PG, Silo & Outbox Integration Tests', () => {
  const ts = Date.now();
  const examId = crypto.randomUUID();
  const cand1 = crypto.randomUUID();
  const cand2 = crypto.randomUUID();
  const cand3 = crypto.randomUUID();
  const app1 = crypto.randomUUID();
  const app2 = crypto.randomUUID();
  const app3 = crypto.randomUUID();
  const testAdminKey = `pg-ans-sheet-admin-${ts}`;

  let centreId: string;
  let server: http.Server;
  let baseUrl: string;
  const createdObjectKeys: string[] = [];
  const createdUploadIds: string[] = [];

  beforeAll(async () => {
    vi.stubEnv('ADMIN_API_KEY', testAdminKey);

    await prisma.examRef.create({
      data: {
        sourceExamId: examId,
        examCode: `ANS-${ts}`,
        title: `Answer Sheet Exam ${ts}`,
        status: 'OPEN',
      },
    });

    const centre = await prisma.examCentre.create({
      data: {
        centreCode: `ANS-CEN-${ts}`,
        name: 'Answer Sheet Upload Centre',
        address: '101 Exam Block',
        district: 'North Delhi',
        totalCapacity: 100,
      },
    });
    centreId = centre.id;

    for (const [idx, pair] of [
      [app1, cand1],
      [app2, cand2],
      [app3, cand3],
    ].entries()) {
      const [applicationId, candidateId] = pair;
      await prisma.confirmedApplicationRef.create({
        data: {
          applicationId,
          candidateId,
          examId,
          applicationNumber: `APP-${ts}-${idx + 1}`,
          candidateFullName: `Candidate ${idx + 1}`,
          sourceEventId: crypto.randomUUID(),
          confirmedAt: new Date(),
        },
      });
      await prisma.centreAllocation.create({
        data: {
          examId,
          applicationId,
          candidateId,
          centreId,
          seatNumber: `S-${idx + 1}`,
          rollNumber: `ANSR-${ts}-${idx + 1}`,
        },
      });
    }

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

    for (const key of createdObjectKeys) {
      await minioClient.removeObject(MINIO_BUCKET, key).catch(() => {});
    }

    if (createdUploadIds.length > 0) {
      await prisma.outboxEvent.deleteMany({
        where: { aggregateId: { in: createdUploadIds } },
      });
    }
    await prisma.answerSheetUpload.deleteMany({ where: { examId } });
    await prisma.centreAllocation.deleteMany({ where: { examId } });
    await prisma.confirmedApplicationRef.deleteMany({ where: { examId } });
    await prisma.examCentre.delete({ where: { id: centreId } }).catch(() => {});
    await prisma.examRef.delete({ where: { sourceExamId: examId } }).catch(() => {});
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
  });

  it('supports resumable chunked upload, verifies SHA-256 in Silo, rejects duplicate completion & duplicate checksums, and publishes outbox', async () => {
    const payloadBuf = Buffer.from(
      JSON.stringify({
        rollNumber: `ANSR-${ts}-1`,
        responses: { Q1: 'A', Q2: 'B', Q3: 'C', Q4: 'D' },
      }),
      'utf8'
    );
    const midpoint = Math.ceil(payloadBuf.length / 2);
    const chunk0 = payloadBuf.subarray(0, midpoint);
    const chunk1 = payloadBuf.subarray(midpoint);
    const expectedSha256 = sha256(payloadBuf);
    const idempotencyKey = `upload-${app1}-${ts}`;

    // 1. Initiate upload session
    const initRes1 = await fetch(`${baseUrl}/api/ops/answer-sheets/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-api-key': testAdminKey,
      },
      body: JSON.stringify({
        examId,
        applicationId: app1,
        mimeType: 'application/json',
        totalChunks: 2,
        totalSizeBytes: payloadBuf.length,
        expectedSha256,
        idempotencyKey,
      }),
    });
    expect(initRes1.status).toBe(201);
    const initBody1 = (await initRes1.json()) as {
      upload: { id: string; status: string };
      uploadedChunks: number[];
    };
    const uploadId = initBody1.upload.id;
    createdUploadIds.push(uploadId);
    expect(initBody1.uploadedChunks).toEqual([]);

    // 2. Upload only chunk 0, then simulate client interruption
    const put0Res = await fetch(`${baseUrl}/api/ops/answer-sheets/${uploadId}/chunks/0`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-api-key': testAdminKey,
      },
      body: JSON.stringify({
        dataBase64: chunk0.toString('base64'),
        chunkSha256: sha256(chunk0),
      }),
    });
    expect(put0Res.status).toBe(200);

    // 3. Resume via same idempotencyKey -> returns uploadedChunks: [0]
    const resumeRes = await fetch(`${baseUrl}/api/ops/answer-sheets/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-api-key': testAdminKey,
      },
      body: JSON.stringify({
        examId,
        applicationId: app1,
        mimeType: 'application/json',
        totalChunks: 2,
        totalSizeBytes: payloadBuf.length,
        expectedSha256,
        idempotencyKey,
      }),
    });
    expect(resumeRes.status).toBe(200);
    const resumeBody = (await resumeRes.json()) as {
      resumed: boolean;
      upload: { id: string };
      uploadedChunks: number[];
    };
    expect(resumeBody.resumed).toBe(true);
    expect(resumeBody.upload.id).toBe(uploadId);
    expect(resumeBody.uploadedChunks).toEqual([0]);

    // 4. Upload remaining chunk 1
    const put1Res = await fetch(`${baseUrl}/api/ops/answer-sheets/${uploadId}/chunks/1`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-api-key': testAdminKey,
      },
      body: JSON.stringify({
        dataBase64: chunk1.toString('base64'),
        chunkSha256: sha256(chunk1),
      }),
    });
    expect(put1Res.status).toBe(200);

    // 5. Complete upload
    const completeRes = await fetch(`${baseUrl}/api/ops/answer-sheets/${uploadId}/complete`, {
      method: 'POST',
      headers: { 'x-admin-api-key': testAdminKey },
    });
    expect(completeRes.status).toBe(200);
    const completeBody = (await completeRes.json()) as {
      idempotent: boolean;
      upload: { id: string; status: string; actualSha256: string; objectKey: string };
      outboxEventId: string;
    };
    expect(completeBody.idempotent).toBe(false);
    expect(completeBody.upload.status).toBe(AnswerSheetUploadStatus.UPLOADED);
    expect(completeBody.upload.actualSha256).toBe(expectedSha256);
    expect(completeBody.upload.objectKey).toContain('answer-sheets/immutable/');
    createdObjectKeys.push(completeBody.upload.objectKey);

    // Verify object in Silo matches exact bytes & checksum
    const storedBuf = await getObjectBuffer(completeBody.upload.objectKey);
    expect(sha256(storedBuf)).toBe(expectedSha256);

    // 6. Scenario 2: Duplicate upload completion is idempotent & creates NO duplicate outbox
    const dupCompleteRes = await fetch(`${baseUrl}/api/ops/answer-sheets/${uploadId}/complete`, {
      method: 'POST',
      headers: { 'x-admin-api-key': testAdminKey },
    });
    expect(dupCompleteRes.status).toBe(200);
    const dupCompleteBody = (await dupCompleteRes.json()) as { idempotent: boolean };
    expect(dupCompleteBody.idempotent).toBe(true);

    const outboxCount = await prisma.outboxEvent.count({
      where: { aggregateId: uploadId, eventType: 'AnswerSheetUploaded' },
    });
    expect(outboxCount).toBe(1);

    // Duplicate upload with same checksum for another application is rejected (409)
    const dupChecksumRes = await fetch(`${baseUrl}/api/ops/answer-sheets/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-api-key': testAdminKey,
      },
      body: JSON.stringify({
        examId,
        applicationId: app2,
        mimeType: 'application/json',
        totalChunks: 1,
        totalSizeBytes: payloadBuf.length,
        expectedSha256,
        idempotencyKey: `dup-checksum-${ts}`,
      }),
    });
    expect(dupChecksumRes.status).toBe(409);

    // Flush outbox via OutboxRelay with a recording queue adapter -> AnswerSheetUploaded.v1 routed to result.events
    const publishedEnvelopes: unknown[] = [];
    const relay = new OutboxRelay({
      getQueue: (qName): BullMqQueueLike => ({
        add: async (_name, data) => {
          expect(qName).toBe(QUEUE_NAMES.RESULT_EVENTS);
          publishedEnvelopes.push(data);
        },
        close: async () => {},
      }),
    });
    await relay.processBatch();
    await relay.stop();

    const outboxRow = await prisma.outboxEvent.findFirst({
      where: { aggregateId: uploadId, eventType: 'AnswerSheetUploaded' },
    });
    expect(outboxRow?.status).toBe(OutboxStatus.PUBLISHED);
    expect(publishedEnvelopes.length).toBe(1);
  });

  it('quarantines corrupt file uploads cleanly and supports admin manual review without emitting outbox events', async () => {
    const expectedBuf = Buffer.from('%PDF-1.4\nValid Expected Content', 'utf8');
    const corruptBuf = Buffer.from('CORRUPTED-GARBAGE-BYTES-DIFFERENT-LEN', 'utf8');

    const initRes = await fetch(`${baseUrl}/api/ops/answer-sheets/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-api-key': testAdminKey,
      },
      body: JSON.stringify({
        examId,
        applicationId: app3,
        mimeType: 'application/pdf',
        totalChunks: 1,
        totalSizeBytes: corruptBuf.length, // same byte count, bad PDF signature!
        expectedSha256: sha256(corruptBuf),
        idempotencyKey: `corrupt-pdf-${ts}`,
      }),
    });
    expect(initRes.status).toBe(201);
    const { upload } = (await initRes.json()) as { upload: { id: string } };
    createdUploadIds.push(upload.id);

    const putRes = await fetch(`${baseUrl}/api/ops/answer-sheets/${upload.id}/chunks/0`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-api-key': testAdminKey,
      },
      body: JSON.stringify({ dataBase64: corruptBuf.toString('base64') }),
    });
    expect(putRes.status).toBe(200);

    const completeRes = await fetch(`${baseUrl}/api/ops/answer-sheets/${upload.id}/complete`, {
      method: 'POST',
      headers: { 'x-admin-api-key': testAdminKey },
    });
    expect(completeRes.status).toBe(422);
    const completeBody = (await completeRes.json()) as {
      quarantined: boolean;
      reason: string;
      upload: { status: string; reviewStatus: string; objectKey: string };
    };
    expect(completeBody.quarantined).toBe(true);
    expect(completeBody.reason).toContain('Corrupt PDF header');
    expect(completeBody.upload.status).toBe(AnswerSheetUploadStatus.QUARANTINED);
    expect(completeBody.upload.reviewStatus).toBe(ManualReviewDecision.PENDING_REVIEW);
    if (completeBody.upload.objectKey) {
      createdObjectKeys.push(completeBody.upload.objectKey);
    }

    // Zero AnswerSheetUploaded outbox events created for quarantined sheet
    const outboxCount = await prisma.outboxEvent.count({
      where: { aggregateId: upload.id },
    });
    expect(outboxCount).toBe(0);

    // Admin reviews and rejects quarantined file
    const reviewRes = await fetch(
      `${baseUrl}/api/ops/answer-sheets/${upload.id}/quarantine-review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-api-key': testAdminKey,
        },
        body: JSON.stringify({
          decision: 'REJECTED',
          note: `Scan corrupted (${expectedBuf.length} vs ${corruptBuf.length}) - re-scan needed`,
        }),
      }
    );
    expect(reviewRes.status).toBe(200);
    const reviewBody = (await reviewRes.json()) as {
      upload: { status: string; reviewStatus: string; reviewedAt: string };
    };
    expect(reviewBody.upload.status).toBe(AnswerSheetUploadStatus.FAILED);
    expect(reviewBody.upload.reviewStatus).toBe(ManualReviewDecision.REJECTED);
    expect(reviewBody.upload.reviewedAt).toBeTruthy();
  });
});
