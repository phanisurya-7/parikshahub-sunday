import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AnswerKeyStatus,
  ScoringOutcomeStatus,
} from '../../generated/prisma';
import { app } from '../app';
import { prisma } from '../config/prisma';
import { redis } from '../config/redis';
import {
  configureResultPublication,
  correctPublishedResult,
  publishExamResults,
  rebuildPublishedResultReadModel,
} from '../services/publication.service';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

describe.runIf(RUN_PG)('Phase I Result Publication, Correction & Rebuild PG Integration Tests', () => {
  const ts = Date.now();
  const examId = crypto.randomUUID();
  const cand1 = crypto.randomUUID();
  const cand2 = crypto.randomUUID();
  const app1 = crypto.randomUUID();
  const app2 = crypto.randomUUID();
  const adminKey = `pg-pub-admin-${ts}`;
  const jwtSecret = `pg-pub-jwt-${ts}`;

  let keyV1Id: string;
  let keyV2Id: string;
  let sheet1Id: string;
  let sheet2Id: string;
  let score1Id: string;
  let score2Id: string;
  let server: http.Server;
  let baseUrl: string;

  const releaseAt = new Date('2026-12-10T10:00:00.000Z');
  const beforeReleaseClock = () => new Date('2026-12-10T09:59:59.000Z');
  const atReleaseClock = () => new Date('2026-12-10T10:00:00.000Z');

  beforeAll(async () => {
    vi.stubEnv('ADMIN_API_KEY', adminKey);
    vi.stubEnv('JWT_SECRET', jwtSecret);

    await prisma.examRef.create({
      data: {
        sourceExamId: examId,
        examCode: `PUB-${ts}`,
        title: `Publication Exam ${ts}`,
        status: 'OPEN',
      },
    });

    await prisma.confirmedApplicationRef.createMany({
      data: [
        {
          applicationId: app1,
          applicationNumber: `PUB-APP-${ts}-1`,
          candidateId: cand1,
          candidateFullName: 'Alice Verma',
          candidateEmail: 'alice@simulated.parikshahub.local',
          candidatePhone: '+919800000001',
          examId,
          sourceEventId: crypto.randomUUID(),
          confirmedAt: new Date(),
        },
        {
          applicationId: app2,
          applicationNumber: `PUB-APP-${ts}-2`,
          candidateId: cand2,
          candidateFullName: 'Bharat Rao',
          candidateEmail: 'bharat@simulated.parikshahub.local',
          candidatePhone: '+919800000002',
          examId,
          sourceEventId: crypto.randomUUID(),
          confirmedAt: new Date(),
        },
      ],
    });

    const s1 = await prisma.answerSheetRef.create({
      data: {
        uploadId: crypto.randomUUID(),
        examId,
        applicationId: app1,
        rollNumber: `PUBR-${ts}-1`,
        s3Bucket: 'parikshahub-uploads',
        s3Key: `pub-test/${examId}/${app1}.json`,
        checksumSha256: 'a'.repeat(64),
        sourceEventId: crypto.randomUUID(),
        uploadedAt: new Date(),
      },
    });
    sheet1Id = s1.id;

    // Intentionally delay creating sheet2 & score2 inside test 1 to verify Scenario 1!
    const k1 = await prisma.answerKeyVersion.create({
      data: {
        examId,
        version: 1,
        isFinal: false,
        status: AnswerKeyStatus.SUPERSEDED,
        publishedAt: new Date(),
        totalQuestions: 2,
        questions: [
          { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
          { questionId: 'Q2', correctOptions: ['B'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
        ],
      },
    });
    keyV1Id = k1.id;

    const k2 = await prisma.answerKeyVersion.create({
      data: {
        examId,
        version: 2,
        isFinal: true,
        status: AnswerKeyStatus.PUBLISHED,
        publishedAt: new Date(),
        totalQuestions: 2,
        questions: [
          { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
          { questionId: 'Q2', correctOptions: ['C'], marksPerCorrect: 4, negativeMarksPerWrong: 1 },
        ],
      },
    });
    keyV2Id = k2.id;

    const sc1 = await prisma.candidateScore.create({
      data: {
        examId,
        applicationId: app1,
        candidateId: cand1,
        rollNumber: `PUBR-${ts}-1`,
        answerSheetRefId: sheet1Id,
        answerKeyVersionId: keyV2Id,
        scoringVersion: 1,
        status: ScoringOutcomeStatus.SCORED,
        rawScore: 8,
        maxScore: 8,
        correctCount: 2,
        incorrectCount: 0,
        unattemptedCount: 0,
        questionBreakdown: [],
        isCurrent: true,
      },
    });
    score1Id = sc1.id;

    await configureResultPublication({
      examId,
      releaseAt: releaseAt.toISOString(),
      expectedScoringVersion: 'v1',
      expectedNormalizationVersion: 'v1',
      normalizationEnabled: true,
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
    await prisma.outboxEvent.deleteMany({ where: { aggregateId: examId } });
    await prisma.resultPublicationAuditLog.deleteMany({ where: { examId } });
    await prisma.publishedResultReadModel.deleteMany({ where: { examId } });
    await prisma.resultPublication.deleteMany({ where: { examId } });
    await prisma.resultPublicationConfig.deleteMany({ where: { examId } });
    await prisma.candidateScore.deleteMany({ where: { examId } });
    await prisma.answerKeyVersion.deleteMany({ where: { examId } });
    await prisma.answerSheetRef.deleteMany({ where: { examId } });
    await prisma.confirmedApplicationRef.deleteMany({ where: { examId } });
    await prisma.examRef.deleteMany({ where: { sourceExamId: examId } });
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
  });

  it('enforces all publication eligibility gates, atomic concurrent publish, read-model availability, controlled correction, and clean projection rebuild', async () => {
    // Scenario 1: Publication rejected when candidate 2's answer sheet is not yet uploaded/scored
    await expect(
      publishExamResults('admin-1', { examId }, { now: atReleaseClock })
    ).rejects.toMatchObject({
      statusCode: 409,
    });

    // Add sheet2, but initially score it against outdated keyV1 (Scenario 2)
    const s2 = await prisma.answerSheetRef.create({
      data: {
        uploadId: crypto.randomUUID(),
        examId,
        applicationId: app2,
        rollNumber: `PUBR-${ts}-2`,
        s3Bucket: 'parikshahub-uploads',
        s3Key: `pub-test/${examId}/${app2}.json`,
        checksumSha256: 'b'.repeat(64),
        sourceEventId: crypto.randomUUID(),
        uploadedAt: new Date(),
      },
    });
    sheet2Id = s2.id;

    const outdatedScore = await prisma.candidateScore.create({
      data: {
        examId,
        applicationId: app2,
        candidateId: cand2,
        rollNumber: `PUBR-${ts}-2`,
        answerSheetRefId: sheet2Id,
        answerKeyVersionId: keyV1Id, // outdated!
        scoringVersion: 1,
        status: ScoringOutcomeStatus.SCORED,
        rawScore: 3,
        maxScore: 8,
        correctCount: 1,
        incorrectCount: 1,
        unattemptedCount: 0,
        questionBreakdown: [],
        isCurrent: true,
      },
    });

    // Scenario 2: Reject publication because app2 was scored against keyV1 instead of final keyV2
    await expect(
      publishExamResults('admin-1', { examId }, { now: atReleaseClock })
    ).rejects.toThrow(/outdated answer-key version/);

    // Rescore app2 cleanly against final keyV2
    await prisma.candidateScore.update({
      where: { id: outdatedScore.id },
      data: { isCurrent: false },
    });
    const sc2 = await prisma.candidateScore.create({
      data: {
        examId,
        applicationId: app2,
        candidateId: cand2,
        rollNumber: `PUBR-${ts}-2`,
        answerSheetRefId: sheet2Id,
        answerKeyVersionId: keyV2Id,
        scoringVersion: 1,
        status: ScoringOutcomeStatus.SCORED,
        rawScore: 6,
        maxScore: 8,
        correctCount: 1,
        incorrectCount: 0,
        unattemptedCount: 1,
        questionBreakdown: [],
        isCurrent: true,
      },
    });
    score2Id = sc2.id;

    // Scenario 3: Reject before configured release time using deterministic clock
    await expect(
      publishExamResults('admin-1', { examId }, { now: beforeReleaseClock })
    ).rejects.toThrow(/has not been reached/);

    // Scenario 4 & 5: Concurrent publication attempts at exact release time -> ONLY ONE active publication!
    const concurrentResults = await Promise.all([
      publishExamResults('admin-1', { examId }, { now: atReleaseClock }),
      publishExamResults('admin-2', { examId }, { now: atReleaseClock }),
      publishExamResults('admin-3', { examId }, { now: atReleaseClock }),
    ]);

    const nonIdempotentCount = concurrentResults.filter((r) => !r.idempotent).length;
    expect(nonIdempotentCount).toBe(1);

    const activePubs = await prisma.resultPublication.findMany({
      where: { examId, isActive: true },
    });
    expect(activePubs.length).toBe(1);
    const pubV1 = activePubs[0];
    expect(pubV1.publicationVersion).toBe(1);
    expect(pubV1.totalCandidates).toBe(2);

    const outboxV1 = await prisma.outboxEvent.findMany({
      where: { aggregateId: examId, eventType: 'ResultPublished' },
    });
    expect(outboxV1.length).toBe(1);
    expect(outboxV1[0].eventVersion).toBe(2);

    // Scenario 6: Candidate reads published result & paginated merit list with NO scoring worker running!
    const candToken1 = jwt.sign({ sub: cand1 }, jwtSecret, { expiresIn: '1h' });
    const candPubRes = await fetch(`${baseUrl}/api/results/published/${app1}`, {
      headers: { Cookie: `parikshahub_token=${candToken1}` },
    });
    expect(candPubRes.status).toBe(200);
    const candPubBody = (await candPubRes.json()) as {
      result: {
        rank: number;
        normalizedScore: number;
        publicationVersion: number;
        answerSheetChecksum: string;
        answerKeyVersionId: string;
        scoringAlgorithmVersion: string;
        normalizationVersion: string;
        candidateScoreId: string;
      };
    };
    expect(candPubBody.result.rank).toBe(1);
    expect(candPubBody.result.normalizedScore).toBe(100);
    expect(candPubBody.result.publicationVersion).toBe(1);
    expect(candPubBody.result.answerSheetChecksum).toBe('a'.repeat(64));
    expect(candPubBody.result.answerKeyVersionId).toBe(keyV2Id);
    expect(candPubBody.result.candidateScoreId).toBe(score1Id);

    const meritRes = await fetch(`${baseUrl}/api/results/merit-list/${examId}?page=1&pageSize=1`);
    expect(meritRes.status).toBe(200);
    const meritBody = (await meritRes.json()) as {
      pagination: { total: number; totalPages: number };
      entries: Array<{ applicationId: string; rank: number }>;
    };
    expect(meritBody.pagination.total).toBe(2);
    expect(meritBody.pagination.totalPages).toBe(2);
    expect(meritBody.entries[0].applicationId).toBe(app1);

    // Scenario 7: Controlled correction updates score & emits ResultPublished.v2 (isCorrection=true, dept notification), preserving v1!
    await prisma.candidateScore.update({
      where: { id: score2Id },
      data: { isCurrent: false },
    });
    await prisma.candidateScore.create({
      data: {
        examId,
        applicationId: app2,
        candidateId: cand2,
        rollNumber: `PUBR-${ts}-2`,
        answerSheetRefId: sheet2Id,
        answerKeyVersionId: keyV2Id,
        scoringVersion: 2,
        status: ScoringOutcomeStatus.SCORED,
        rawScore: 8,
        maxScore: 8,
        correctCount: 2,
        incorrectCount: 0,
        unattemptedCount: 0,
        questionBreakdown: [],
        isCurrent: true,
      },
    });

    const corrRes = await correctPublishedResult(
      'controller-1',
      examId,
      {
        correctionReason: 'Corrected OMR misread for Bharat Rao after panel audit',
      },
      { now: atReleaseClock }
    );
    expect(corrRes.idempotent).toBe(false);
    expect(corrRes.publication.publicationVersion).toBe(2);
    expect(corrRes.publication.isCorrection).toBe(true);

    const allPubs = await prisma.resultPublication.findMany({
      where: { examId },
      orderBy: [{ publicationVersion: 'asc' }],
    });
    expect(allPubs.length).toBe(2);
    expect(allPubs[0].isActive).toBe(false);
    expect(allPubs[0].totalCandidates).toBe(2); // v1 preserved intact
    expect(allPubs[1].isActive).toBe(true);

    // Verify ResultPublished.v2 outbox event has departmentNotificationRequired = true
    const outboxAfterCorr = await prisma.outboxEvent.findMany({
      where: { aggregateId: examId, eventType: 'ResultPublished' },
      orderBy: [{ createdAt: 'asc' }],
    });
    expect(outboxAfterCorr.length).toBe(2);
    const corrPayload = outboxAfterCorr[1].payload as Record<string, unknown>;
    expect(corrPayload.isCorrection).toBe(true);
    expect(corrPayload.departmentNotificationRequired).toBe(true);

    // Scenario 13: Wipe read model & rebuild repeatedly -> zero duplicates & zero extra outbox notifications!
    await prisma.publishedResultReadModel.deleteMany({ where: { examId } });
    const rebuild1 = await rebuildPublishedResultReadModel('ops-admin', examId);
    const rebuild2 = await rebuildPublishedResultReadModel('ops-admin', examId);

    expect(rebuild1.rebuiltEntries).toBe(2);
    expect(rebuild1.notificationsEmitted).toBe(0);
    expect(rebuild2.rebuiltEntries).toBe(2);

    const rebuiltRows = await prisma.publishedResultReadModel.findMany({
      where: { examId },
      orderBy: [{ rank: 'asc' }],
    });
    expect(rebuiltRows.length).toBe(2);
    expect(rebuiltRows.every((r) => r.publicationVersion === 2 && r.normalizedScore === 100)).toBe(
      true
    );

    const finalOutboxCount = await prisma.outboxEvent.count({
      where: { aggregateId: examId, eventType: 'ResultPublished' },
    });
    expect(finalOutboxCount).toBe(2); // unchanged by rebuilds!
  });
});
