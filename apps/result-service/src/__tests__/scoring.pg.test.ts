import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { Queue } from 'bullmq';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ScoringJobStatus, ScoringOutcomeStatus } from '../../generated/prisma';
import { app } from '../app';
import { QUEUE_NAMES } from '../config/contracts';
import { minioClient, MINIO_BUCKET, putObjectBuffer } from '../config/minio';
import { prisma } from '../config/prisma';
import { redis, redisConnectionOptions } from '../config/redis';
import { enqueueScoringJobsForExam, processScoringJob } from '../services/scoring.service';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe.runIf(RUN_PG)('Scoring, Key Traceability & Rescoring PG Integration Tests', () => {
  const ts = Date.now();
  const examId = crypto.randomUUID();
  const cand1 = crypto.randomUUID();
  const candUnreadable = crypto.randomUUID();
  const app1 = crypto.randomUUID();
  const appUnreadable = crypto.randomUUID();
  const adminKey = `pg-res-admin-${ts}`;
  const jwtSecret = `pg-res-jwt-secret-${ts}`;
  const queueName = `${QUEUE_NAMES.SCORING_JOBS}.pgtest.${ts}`;

  let testQueue: Queue;
  let server: http.Server;
  let baseUrl: string;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    vi.stubEnv('ADMIN_API_KEY', adminKey);
    vi.stubEnv('JWT_SECRET', jwtSecret);
    vi.stubEnv('SCORING_QUEUE_NAME', queueName);

    testQueue = new Queue(queueName, { connection: redisConnectionOptions });

    await prisma.examRef.create({
      data: {
        sourceExamId: examId,
        examCode: `RES-${ts}`,
        title: `Result Test Exam ${ts}`,
        status: 'OPEN',
      },
    });

    await prisma.confirmedApplicationRef.createMany({
      data: [
        {
          applicationId: app1,
          applicationNumber: `APP-R1-${ts}`,
          candidateId: cand1,
          candidateFullName: 'Scored Candidate',
          examId,
          sourceEventId: crypto.randomUUID(),
          confirmedAt: new Date(),
        },
        {
          applicationId: appUnreadable,
          applicationNumber: `APP-R2-${ts}`,
          candidateId: candUnreadable,
          candidateFullName: 'Unreadable Scan Candidate',
          examId,
          sourceEventId: crypto.randomUUID(),
          confirmedAt: new Date(),
        },
      ],
    });

    const readableBuf = Buffer.from(
      JSON.stringify({
        rollNumber: `R-${ts}-1`,
        responses: { Q1: 'A', Q2: 'C', Q3: 'B' },
      }),
      'utf8'
    );
    const unreadableBuf = Buffer.from(
      JSON.stringify({
        unreadable: true,
        reason: 'OMR timing track damaged near corner',
      }),
      'utf8'
    );

    const key1 = `test-sheets/${examId}/${app1}.json`;
    const key2 = `test-sheets/${examId}/${appUnreadable}.json`;
    createdKeys.push(key1, key2);

    await putObjectBuffer(MINIO_BUCKET, key1, readableBuf, 'application/json');
    await putObjectBuffer(MINIO_BUCKET, key2, unreadableBuf, 'application/json');

    await prisma.answerSheetRef.createMany({
      data: [
        {
          uploadId: crypto.randomUUID(),
          examId,
          applicationId: app1,
          rollNumber: `R-${ts}-1`,
          s3Bucket: MINIO_BUCKET,
          s3Key: key1,
          checksumSha256: sha256(readableBuf),
          sourceEventId: crypto.randomUUID(),
          uploadedAt: new Date(),
        },
        {
          uploadId: crypto.randomUUID(),
          examId,
          applicationId: appUnreadable,
          rollNumber: `R-${ts}-2`,
          s3Bucket: MINIO_BUCKET,
          s3Key: key2,
          checksumSha256: sha256(unreadableBuf),
          sourceEventId: crypto.randomUUID(),
          uploadedAt: new Date(),
        },
      ],
    });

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
    if (testQueue) {
      await testQueue.obliterate({ force: true }).catch(() => {});
      await testQueue.close().catch(() => {});
    }
    for (const k of createdKeys) {
      await minioClient.removeObject(MINIO_BUCKET, k).catch(() => {});
    }
    await prisma.outboxEvent.deleteMany({
      where: { aggregateId: { in: [examId] } },
    });
    const scoreRows = await prisma.candidateScore.findMany({
      where: { examId },
      select: { id: true },
    });
    if (scoreRows.length > 0) {
      await prisma.outboxEvent.deleteMany({
        where: { aggregateId: { in: scoreRows.map((s) => s.id) } },
      });
    }
    const keyRows = await prisma.answerKeyVersion.findMany({
      where: { examId },
      select: { id: true },
    });
    if (keyRows.length > 0) {
      await prisma.outboxEvent.deleteMany({
        where: { aggregateId: { in: keyRows.map((k) => k.id) } },
      });
    }
    await prisma.scoringJob.deleteMany({ where: { examId } });
    await prisma.candidateScore.deleteMany({ where: { examId } });
    await prisma.answerKeyVersion.deleteMany({ where: { examId } });
    await prisma.answerSheetRef.deleteMany({ where: { examId } });
    await prisma.confirmedApplicationRef.deleteMany({ where: { examId } });
    await prisma.examRef.deleteMany({ where: { sourceExamId: examId } });
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
  });

  it('scores valid & unreadable sheets, prevents duplicate scoring, revises key cleanly, and preserves historical score runs', async () => {
    // 1. Create Draft Answer Key v1: Q1=A (+4/-1), Q2=B (+4/-1), Q3=D (+4/-1)
    // Candidate responses: Q1=A (+4), Q2=C (-1), Q3=B (-1) -> v1 score = +2
    const draftRes = await fetch(`${baseUrl}/api/results/answer-keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
      body: JSON.stringify({
        examId,
        revisionNote: 'Provisional Key v1',
        questions: [
          { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
          { questionId: 'Q2', correctOptions: ['B'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
          { questionId: 'Q3', correctOptions: ['D'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
        ],
      }),
    });
    expect(draftRes.status).toBe(201);
    const { answerKey: keyV1 } = (await draftRes.json()) as {
      answerKey: { id: string; version: number; status: string };
    };
    expect(keyV1.version).toBe(1);

    // Publish v1 via API -> enqueueScoringJobsForExam (also test deduplication right after)
    const pubRes = await fetch(`${baseUrl}/api/results/answer-keys/${keyV1.id}/publish`, {
      method: 'POST',
      headers: { 'x-admin-api-key': adminKey },
    });
    expect(pubRes.status).toBe(200);

    // Enqueuing again for keyV1 must skip all existing jobs (Scenario 5: duplicate scoring prevented)
    const dupEnqueue = await enqueueScoringJobsForExam({
      examId,
      answerKeyVersionId: keyV1.id,
      triggerReason: 'DUPLICATE_TRIGGER',
      queue: testQueue,
    });
    expect(dupEnqueue.enqueued).toBe(0);
    expect(dupEnqueue.skippedExisting).toBe(2);

    // Fetch queued ScoringJobs for keyV1 and process both
    const v1Jobs = await prisma.scoringJob.findMany({
      where: { examId, answerKeyVersionId: keyV1.id },
    });
    expect(v1Jobs.length).toBe(2);

    for (const j of v1Jobs) {
      await processScoringJob({
        jobType: 'SCORE_ANSWER_SHEET',
        scoringJobId: j.id,
        examId: j.examId,
        applicationId: j.applicationId,
        answerSheetRefId: j.answerSheetRefId,
        answerKeyVersionId: j.answerKeyVersionId,
        scoringVersion: 1,
        correlationId: j.correlationId,
        triggerReason: j.triggerReason ?? 'TEST',
      });
    }

    // Re-running processScoringJob for app1 on keyV1 MUST skip cleanly as duplicate
    const app1Job = v1Jobs.find((j) => j.applicationId === app1)!;
    const replayOutcome = await processScoringJob({
      jobType: 'SCORE_ANSWER_SHEET',
      scoringJobId: app1Job.id,
      examId,
      applicationId: app1,
      answerSheetRefId: app1Job.answerSheetRefId,
      answerKeyVersionId: keyV1.id,
      scoringVersion: 1,
      correlationId: app1Job.correlationId,
      triggerReason: 'REPLAY',
    });
    expect(replayOutcome.status).toBe('duplicate_skipped');

    // Scenario 4 check: unreadable sheet is MANUAL_REVIEW_REQUIRED
    const unreadableScore = await prisma.candidateScore.findFirst({
      where: { examId, applicationId: appUnreadable },
    });
    expect(unreadableScore?.status).toBe(ScoringOutcomeStatus.MANUAL_REVIEW_REQUIRED);
    expect(unreadableScore?.manualReviewReason).toContain('OMR timing track damaged');

    // Scenario 7 check: app1 score = +2, traced exactly to keyV1
    const v1Score = await prisma.candidateScore.findFirst({
      where: { examId, applicationId: app1, answerKeyVersionId: keyV1.id },
    });
    expect(v1Score?.status).toBe(ScoringOutcomeStatus.SCORED);
    expect(v1Score?.rawScore).toBe(2);
    expect(v1Score?.isCurrent).toBe(true);

    // Scenario 8 & 9: Revise key -> v2 changes Q2 correct option to C, drops Q3 (+4 for all)
    // Expected new score for app1: Q1=A (+4), Q2=C (+4), Q3=dropped (+4) -> +12!
    const reviseRes = await fetch(`${baseUrl}/api/results/answer-keys/${keyV1.id}/revise`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
      body: JSON.stringify({
        revisionNote: 'Panel revised Q2 to C and dropped Q3',
        isFinal: true,
        triggerRescoring: true,
        questions: [
          { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
          { questionId: 'Q2', correctOptions: ['C'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
          {
            questionId: 'Q3',
            correctOptions: [],
            isDropped: true,
            droppedFullMarks: true,
            marksPerCorrect: 4,
            negativeMarksPerWrong: 0,
          },
        ],
      }),
    });
    expect(reviseRes.status).toBe(201);
    const { answerKey: keyV2 } = (await reviseRes.json()) as {
      answerKey: { id: string; version: number; status: string };
    };
    expect(keyV2.version).toBe(2);

    const v2Jobs = await prisma.scoringJob.findMany({
      where: { examId, answerKeyVersionId: keyV2.id },
    });
    expect(v2Jobs.length).toBe(2);

    for (const j of v2Jobs) {
      await processScoringJob({
        jobType: 'SCORE_ANSWER_SHEET',
        scoringJobId: j.id,
        examId: j.examId,
        applicationId: j.applicationId,
        answerSheetRefId: j.answerSheetRefId,
        answerKeyVersionId: j.answerKeyVersionId,
        scoringVersion: 1,
        correlationId: j.correlationId,
        triggerReason: 'RESCORE_V2',
      });
    }

    // Check candidate authenticated endpoint: active score is v2 (+12) AND v1 (+2) is preserved in history!
    const token = jwt.sign({ sub: cand1 }, jwtSecret, { expiresIn: '1h' });
    const historyRes = await fetch(`${baseUrl}/api/results/scores/${app1}`, {
      headers: { Cookie: `parikshahub_token=${token}` },
    });
    expect(historyRes.status).toBe(200);
    const historyBody = (await historyRes.json()) as {
      currentScore: { rawScore: number; answerKeyVersionId: string; isCurrent: boolean };
      history: Array<{
        rawScore: number;
        answerKeyVersionId: string;
        isCurrent: boolean;
        answerKeyVersion: { version: number };
      }>;
    };

    expect(historyBody.currentScore.answerKeyVersionId).toBe(keyV2.id);
    expect(historyBody.currentScore.rawScore).toBe(12);
    expect(historyBody.currentScore.isCurrent).toBe(true);

    expect(historyBody.history.length).toBe(2);
    const preservedV1 = historyBody.history.find((h) => h.answerKeyVersionId === keyV1.id);
    expect(preservedV1?.rawScore).toBe(2);
    expect(preservedV1?.isCurrent).toBe(false);
    expect(preservedV1?.answerKeyVersion.version).toBe(1);

    const finishedJobsCount = await prisma.scoringJob.count({
      where: {
        examId,
        status: { in: [ScoringJobStatus.COMPLETED, ScoringJobStatus.MANUAL_REVIEW_REQUIRED] },
      },
    });
    expect(finishedJobsCount).toBe(4);
  });
});
