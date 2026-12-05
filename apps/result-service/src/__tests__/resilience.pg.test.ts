import crypto from 'crypto';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScoringJobStatus, ScoringOutcomeStatus } from '../../generated/prisma';
import { createEventEnvelope, EVENT_TYPES } from '../config/contracts';
import { minioClient, MINIO_BUCKET, putObjectBuffer } from '../config/minio';
import { prisma } from '../config/prisma';
import { redis, redisConnectionOptions } from '../config/redis';
import { processResultDomainEvent } from '../consumers/resultEvents.consumer';
import { processScoringJob, ScoreSheetJobPayload } from '../services/scoring.service';
import { createScoringWorker } from '../workers/scoring.worker';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe.runIf(RUN_PG)('Result Service Concurrency, Crash Recovery & Silo Retry Tests', () => {
  const ts = Date.now();
  const examId = crypto.randomUUID();
  const cand1 = crypto.randomUUID();
  const app1 = crypto.randomUUID();
  const cand2 = crypto.randomUUID();
  const app2 = crypto.randomUUID();
  const queueName = `scoring.jobs.resilience.${ts}`;
  const createdKeys: string[] = [];

  let testQueue: Queue;

  beforeAll(async () => {
    testQueue = new Queue(queueName, { connection: redisConnectionOptions });
  });

  afterAll(async () => {
    if (testQueue) {
      await testQueue.obliterate({ force: true }).catch(() => {});
      await testQueue.close().catch(() => {});
    }
    for (const k of createdKeys) {
      await minioClient.removeObject(MINIO_BUCKET, k).catch(() => {});
    }
    const scoreRows = await prisma.candidateScore.findMany({
      where: { examId },
      select: { id: true },
    });
    if (scoreRows.length > 0) {
      await prisma.outboxEvent.deleteMany({
        where: { aggregateId: { in: scoreRows.map((s) => s.id) } },
      });
    }
    await prisma.processedEvent.deleteMany({
      where: { eventId: { in: [] } },
    });
    await prisma.scoringJob.deleteMany({ where: { examId } });
    await prisma.candidateScore.deleteMany({ where: { examId } });
    await prisma.answerKeyVersion.deleteMany({ where: { examId } });
    await prisma.answerSheetRef.deleteMany({ where: { examId } });
    await prisma.confirmedApplicationRef.deleteMany({ where: { examId } });
    await prisma.examRef.deleteMany({ where: { sourceExamId: examId } });
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
  });

  it('Scenario 11: processes concurrent duplicate domain events idempotently via processed_events', async () => {
    const sheetBuf = Buffer.from(
      JSON.stringify({ responses: { Q1: 'A', Q2: 'B' } }),
      'utf8'
    );
    const s3Key = `resilience-sheets/${examId}/${app1}.json`;
    createdKeys.push(s3Key);
    await putObjectBuffer(MINIO_BUCKET, s3Key, sheetBuf, 'application/json');

    const examEvt = createEventEnvelope({
      eventType: EVENT_TYPES.EXAM_CATALOG_UPSERTED,
      aggregateId: examId,
      payload: {
        examId,
        examCode: `RSL-${ts}`,
        title: `Resilience Exam ${ts}`,
        status: 'OPEN',
        applicationStartDate: new Date().toISOString(),
        applicationEndDate: new Date(Date.now() + 86400000).toISOString(),
        applicationFee: '500.00',
      },
    });

    const appEvt = createEventEnvelope({
      eventType: EVENT_TYPES.APPLICATION_CONFIRMED,
      aggregateId: app1,
      payload: {
        applicationId: app1,
        applicationNumber: `RSL-APP-${ts}`,
        candidateId: cand1,
        examId,
        paymentId: crypto.randomUUID(),
        gatewayTransactionId: null,
        candidateSnapshot: { fullName: 'Resilience Candidate', dateOfBirth: '2000-01-01' },
        confirmedAt: new Date().toISOString(),
      },
    });

    const uploadEvt = createEventEnvelope({
      eventType: EVENT_TYPES.ANSWER_SHEET_UPLOADED,
      aggregateId: crypto.randomUUID(),
      payload: {
        uploadId: crypto.randomUUID(),
        examId,
        applicationId: app1,
        rollNumber: `RSL-ROLL-${ts}-1`,
        s3Bucket: MINIO_BUCKET,
        s3Key,
        checksumSha256: sha256(sheetBuf),
        uploadedAt: new Date().toISOString(),
      },
    });

    const [examOutcomes, appOutcomes, uploadOutcomes] = await Promise.all([
      Promise.all([1, 2, 3].map(() => processResultDomainEvent(examEvt))),
      Promise.all([1, 2, 3].map(() => processResultDomainEvent(appEvt))),
      Promise.all([1, 2, 3].map(() => processResultDomainEvent(uploadEvt))),
    ]);

    expect(examOutcomes.filter((o) => o.status === 'processed').length).toBe(1);
    expect(appOutcomes.filter((o) => o.status === 'processed').length).toBe(1);
    expect(uploadOutcomes.filter((o) => o.status === 'processed').length).toBe(1);

    const refCount = await prisma.answerSheetRef.count({ where: { examId, applicationId: app1 } });
    expect(refCount).toBe(1);
  });

  it('Scenario 6 & 12: recovers crashed scoring worker jobs and succeeds after transient Silo failures', async () => {
    const keyVersion = await prisma.answerKeyVersion.create({
      data: {
        examId,
        version: 1,
        status: 'PUBLISHED',
        publishedAt: new Date(),
        totalQuestions: 2,
        questions: [
          { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 5, negativeMarksPerWrong: 0 },
          { questionId: 'Q2', correctOptions: ['B'], marksPerCorrect: 5, negativeMarksPerWrong: 0 },
        ],
      },
    });

    await prisma.confirmedApplicationRef.create({
      data: {
        applicationId: app2,
        applicationNumber: `RSL-APP2-${ts}`,
        candidateId: cand2,
        candidateFullName: 'Crash Test Candidate',
        examId,
        sourceEventId: crypto.randomUUID(),
        confirmedAt: new Date(),
      },
    });

    const sheetBuf2 = Buffer.from(
      JSON.stringify({ responses: { Q1: 'A', Q2: 'B' } }),
      'utf8'
    );
    const s3Key2 = `resilience-sheets/${examId}/${app2}.json`;
    createdKeys.push(s3Key2);
    await putObjectBuffer(MINIO_BUCKET, s3Key2, sheetBuf2, 'application/json');

    const sheetRef2 = await prisma.answerSheetRef.create({
      data: {
        uploadId: crypto.randomUUID(),
        examId,
        applicationId: app2,
        rollNumber: `RSL-ROLL-${ts}-2`,
        s3Bucket: MINIO_BUCKET,
        s3Key: s3Key2,
        checksumSha256: sha256(sheetBuf2),
        sourceEventId: crypto.randomUUID(),
        uploadedAt: new Date(),
      },
    });

    const bullmqJobId = `resilience__${examId}__${app2}`;
    const jobRow = await prisma.scoringJob.create({
      data: {
        examId,
        applicationId: app2,
        answerSheetRefId: sheetRef2.id,
        answerKeyVersionId: keyVersion.id,
        bullmqJobId,
        correlationId: crypto.randomUUID(),
        triggerReason: 'CRASH_AND_RETRY_TEST',
        status: ScoringJobStatus.QUEUED,
      },
    });

    const jobPayload: ScoreSheetJobPayload = {
      jobType: 'SCORE_ANSWER_SHEET',
      scoringJobId: jobRow.id,
      examId,
      applicationId: app2,
      answerSheetRefId: sheetRef2.id,
      answerKeyVersionId: keyVersion.id,
      scoringVersion: 1,
      correlationId: jobRow.correlationId,
      triggerReason: 'CRASH_AND_RETRY_TEST',
    };

    // Simulate: Attempt 1 crashes worker (hangs past short lock -> killed abruptly),
    // Attempts 2 & 3 experience transient Silo ECONNRESET, Attempt 4 succeeds!
    let deliveryAttempts = 0;
    let firstAttemptStartedResolve: () => void;
    const firstAttemptStarted = new Promise<void>((r) => {
      firstAttemptStartedResolve = r;
    });

    const crashedWorker = createScoringWorker({
      queueName,
      lockDurationMs: 1200,
      stalledIntervalMs: 400,
      processor: async () => {
        deliveryAttempts += 1;
        firstAttemptStartedResolve();
        // Stall intentionally until worker is forcibly terminated
        await new Promise((r) => setTimeout(r, 10_000));
      },
    });
    await crashedWorker.waitUntilReady();

    await testQueue.add('SCORE_ANSWER_SHEET', jobPayload, {
      jobId: bullmqJobId,
      attempts: 6,
      backoff: { type: 'fixed', delay: 150 },
    });

    await firstAttemptStarted;
    await crashedWorker.close(true); // Forced worker crash!

    // Start recovery worker whose Silo storage throws transiently once before succeeding
    let completedResolve: () => void;
    const completedPromise = new Promise<void>((r) => {
      completedResolve = r;
    });

    let siloReads = 0;
    const recoveryWorker = createScoringWorker({
      queueName,
      lockDurationMs: 5000,
      stalledIntervalMs: 400,
      processor: async (job) => {
        deliveryAttempts += 1;
        return processScoringJob(job.data as ScoreSheetJobPayload, {
          storage: {
            ensureBucketExists: async () => {},
            putObjectBuffer: async () => {},
            getObjectBuffer: async () => {
              siloReads += 1;
              if (siloReads === 1) {
                throw new Error('Transient Silo socket timeout ECONNRESET');
              }
              return sheetBuf2;
            },
          },
        });
      },
    });
    recoveryWorker.on('completed', () => completedResolve());
    await recoveryWorker.waitUntilReady();

    await completedPromise;
    await recoveryWorker.close();

    expect(deliveryAttempts).toBeGreaterThanOrEqual(3); // crashed + 1 Silo fail + 1 recovery pass
    expect(siloReads).toBe(2);

    const scoreRow = await prisma.candidateScore.findFirst({
      where: { examId, applicationId: app2 },
    });
    expect(scoreRow?.status).toBe(ScoringOutcomeStatus.SCORED);
    expect(scoreRow?.rawScore).toBe(10);
  }, 20000);
});
