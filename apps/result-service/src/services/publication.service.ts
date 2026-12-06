import crypto from 'crypto';
import {
  AnswerKeyStatus,
  Prisma,
  ScoringJobStatus,
  ScoringOutcomeStatus,
} from '../../generated/prisma';
import {
  createEventEnvelope,
  EVENT_TYPES,
  ResultPublishedRecipientSnapshot,
} from '../config/contracts';
import { prisma } from '../config/prisma';
import { enqueueOutboxEvent } from '../outbox/writer';
import { ResultServiceError } from './scoring.service';

export type ClockFn = () => Date;

export const DEFAULT_TIE_BREAKER_RULE =
  'NORM_DESC_RAW_DESC_CORRECT_DESC_INCORRECT_ASC_APPNUM_ASC';

export interface PublicationEligibilityReport {
  eligible: boolean;
  examId: string;
  reasons: string[];
  checkedAt: string;
  releaseAt: string | null;
  finalAnswerKeyVersionId: string | null;
  finalAnswerKeyVersion: number | null;
  confirmedCandidateCount: number;
  uploadedSheetCount: number;
  scoredCandidateCount: number;
  scoringAlgorithmVersion: string;
  normalizationVersion: string;
  normalizationEnabled: boolean;
}

export interface RankableCandidateScore {
  applicationId: string;
  applicationNumber: string;
  candidateId: string;
  candidateName: string;
  candidateEmail: string | null;
  candidatePhone: string | null;
  rollNumber: string;
  answerSheetRefId: string;
  answerSheetS3Key: string;
  answerSheetChecksum: string;
  answerKeyVersionId: string;
  answerKeyVersion: number;
  candidateScoreId: string;
  rawScore: number;
  maxScore: number;
  normalizedScore: number;
  correctCount: number;
  incorrectCount: number;
  unattemptedCount: number;
  droppedCount: number;
}

export interface RankedMeritCandidate extends RankableCandidateScore {
  rank: number;
}

function roundScore(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function computeNormalizedScore(
  rawScore: number,
  maxScore: number,
  normalizationEnabled: boolean
): number {
  if (!normalizationEnabled) {
    return roundScore(rawScore);
  }
  if (maxScore <= 0) {
    return 0;
  }
  return roundScore((rawScore / maxScore) * 100);
}

/**
 * Deterministic merit list ranking:
 * 1. normalizedScore descending
 * 2. rawScore descending
 * 3. correctCount descending
 * 4. incorrectCount ascending
 * 5. applicationNumber ascending (lexicographic stable final tie-breaker)
 */
export function rankMeritCandidates(
  items: RankableCandidateScore[]
): RankedMeritCandidate[] {
  const sorted = [...items].sort((a, b) => {
    if (b.normalizedScore !== a.normalizedScore) {
      return b.normalizedScore - a.normalizedScore;
    }
    if (b.rawScore !== a.rawScore) {
      return b.rawScore - a.rawScore;
    }
    if (b.correctCount !== a.correctCount) {
      return b.correctCount - a.correctCount;
    }
    if (a.incorrectCount !== b.incorrectCount) {
      return a.incorrectCount - b.incorrectCount;
    }
    if (a.applicationNumber < b.applicationNumber) return -1;
    if (a.applicationNumber > b.applicationNumber) return 1;
    return a.applicationId < b.applicationId ? -1 : a.applicationId > b.applicationId ? 1 : 0;
  });

  return sorted.map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
}

type DbReader = Prisma.TransactionClient | typeof prisma;

export async function configureResultPublication(input: {
  examId: string;
  releaseAt: string;
  expectedScoringVersion?: string;
  expectedNormalizationVersion?: string;
  normalizationEnabled?: boolean;
  tieBreakerRule?: string;
}) {
  const examRef = await prisma.examRef.findUnique({
    where: { sourceExamId: input.examId },
  });
  if (!examRef) {
    throw new ResultServiceError('ExamRef not found in result_db for this examId', 404);
  }

  return prisma.resultPublicationConfig.upsert({
    where: { examId: input.examId },
    create: {
      examId: input.examId,
      releaseAt: new Date(input.releaseAt),
      expectedScoringVersion: input.expectedScoringVersion ?? 'v1',
      expectedNormalizationVersion: input.expectedNormalizationVersion ?? 'v1',
      normalizationEnabled: input.normalizationEnabled ?? false,
      tieBreakerRule: input.tieBreakerRule ?? DEFAULT_TIE_BREAKER_RULE,
    },
    update: {
      releaseAt: new Date(input.releaseAt),
      ...(input.expectedScoringVersion
        ? { expectedScoringVersion: input.expectedScoringVersion }
        : {}),
      ...(input.expectedNormalizationVersion
        ? { expectedNormalizationVersion: input.expectedNormalizationVersion }
        : {}),
      ...(input.normalizationEnabled !== undefined
        ? { normalizationEnabled: input.normalizationEnabled }
        : {}),
      ...(input.tieBreakerRule ? { tieBreakerRule: input.tieBreakerRule } : {}),
    },
  });
}

async function assessEligibility(
  db: DbReader,
  examId: string,
  options: {
    answerKeyVersionId?: string;
    scoringAlgorithmVersion?: string;
    normalizationVersion?: string;
    normalizationEnabled?: boolean;
    releaseAtOverride?: string;
    now?: ClockFn;
  } = {}
): Promise<{
  report: PublicationEligibilityReport;
  examRef: { sourceExamId: string; examCode: string; title: string } | null;
  finalKey: { id: string; version: number } | null;
  candidates: RankableCandidateScore[];
  releaseAtDate: Date;
}> {
  const nowFn = options.now ?? (() => new Date());
  const currentTime = nowFn();

  const [examRef, pubConfig, publishedFinalKey, confirmedApps, sheets, currentScores, pendingJobs] =
    await Promise.all([
      db.examRef.findUnique({ where: { sourceExamId: examId } }),
      db.resultPublicationConfig.findUnique({ where: { examId } }),
      db.answerKeyVersion.findFirst({
        where: {
          examId,
          status: AnswerKeyStatus.PUBLISHED,
          ...(options.answerKeyVersionId ? { id: options.answerKeyVersionId } : {}),
        },
        orderBy: [{ version: 'desc' }],
      }),
      db.confirmedApplicationRef.findMany({
        where: { examId },
        orderBy: [{ applicationNumber: 'asc' }],
      }),
      db.answerSheetRef.findMany({ where: { examId } }),
      db.candidateScore.findMany({
        where: { examId, isCurrent: true },
      }),
      db.scoringJob.findMany({
        where: {
          examId,
          status: {
            in: [
              ScoringJobStatus.QUEUED,
              ScoringJobStatus.RUNNING,
              ScoringJobStatus.FAILED,
              ScoringJobStatus.MANUAL_REVIEW_REQUIRED,
            ],
          },
        },
      }),
    ]);

  const reasons: string[] = [];
  const scoringVersion =
    options.scoringAlgorithmVersion ?? pubConfig?.expectedScoringVersion ?? 'v1';
  const normalizationVersion =
    options.normalizationVersion ?? pubConfig?.expectedNormalizationVersion ?? 'v1';
  const normalizationEnabled =
    options.normalizationEnabled ?? pubConfig?.normalizationEnabled ?? false;
  const releaseAtDate = options.releaseAtOverride
    ? new Date(options.releaseAtOverride)
    : pubConfig?.releaseAt ?? currentTime;

  if (!examRef) {
    reasons.push('ExamRef not found in result_db');
  }

  if (pubConfig) {
    if (
      options.scoringAlgorithmVersion &&
      options.scoringAlgorithmVersion !== pubConfig.expectedScoringVersion
    ) {
      reasons.push(
        `Scoring version mismatch: requested "${options.scoringAlgorithmVersion}", configured "${pubConfig.expectedScoringVersion}"`
      );
    }
    if (
      options.normalizationVersion &&
      options.normalizationVersion !== pubConfig.expectedNormalizationVersion
    ) {
      reasons.push(
        `Normalization version mismatch: requested "${options.normalizationVersion}", configured "${pubConfig.expectedNormalizationVersion}"`
      );
    }
  }

  if (currentTime.getTime() < releaseAtDate.getTime()) {
    reasons.push(
      `Release time ${releaseAtDate.toISOString()} has not been reached (current time ${currentTime.toISOString()})`
    );
  }

  if (!publishedFinalKey) {
    reasons.push('No PUBLISHED answer key version found for this exam');
  } else if (!publishedFinalKey.isFinal) {
    reasons.push(
      `Published answer key v${publishedFinalKey.version} is not marked final (isFinal=true required)`
    );
  }

  if (confirmedApps.length === 0) {
    reasons.push('No confirmed applications exist for this exam');
  }

  const sheetByApp = new Map(sheets.map((s) => [s.applicationId, s]));
  const scoreByApp = new Map(currentScores.map((s) => [s.applicationId, s]));

  const unscoredOrMissingApps: string[] = [];
  const manualReviewApps: string[] = [];
  const outdatedKeyApps: string[] = [];

  for (const app of confirmedApps) {
    const sheet = sheetByApp.get(app.applicationId);
    const score = scoreByApp.get(app.applicationId);
    if (!sheet || !score) {
      unscoredOrMissingApps.push(app.applicationNumber);
      continue;
    }
    if (score.status !== ScoringOutcomeStatus.SCORED) {
      manualReviewApps.push(app.applicationNumber);
      continue;
    }
    if (publishedFinalKey && score.answerKeyVersionId !== publishedFinalKey.id) {
      outdatedKeyApps.push(app.applicationNumber);
    }
  }

  if (unscoredOrMissingApps.length > 0) {
    reasons.push(
      `Eligible candidates missing completed answer-sheet scoring: ${unscoredOrMissingApps.slice(0, 5).join(', ')}`
    );
  }
  if (manualReviewApps.length > 0) {
    reasons.push(
      `Answer sheets still require manual review: ${manualReviewApps.slice(0, 5).join(', ')}`
    );
  }
  if (outdatedKeyApps.length > 0) {
    reasons.push(
      `Candidate scores computed against outdated answer-key version: ${outdatedKeyApps.slice(0, 5).join(', ')}`
    );
  }

  // Block publication if there are active pending/failed/manual jobs targeting the final key (or exam)
  const relevantPendingJobs = publishedFinalKey
    ? pendingJobs.filter((j) => j.answerKeyVersionId === publishedFinalKey.id)
    : pendingJobs;
  if (relevantPendingJobs.length > 0) {
    reasons.push(
      `${relevantPendingJobs.length} scoring job(s) are still pending, running, failed, or awaiting manual review`
    );
  }

  const candidates: RankableCandidateScore[] = [];
  if (reasons.length === 0 && publishedFinalKey) {
    for (const app of confirmedApps) {
      const sheet = sheetByApp.get(app.applicationId)!;
      const score = scoreByApp.get(app.applicationId)!;
      candidates.push({
        applicationId: app.applicationId,
        applicationNumber: app.applicationNumber,
        candidateId: app.candidateId,
        candidateName: app.candidateFullName,
        candidateEmail: app.candidateEmail,
        candidatePhone: app.candidatePhone,
        rollNumber: sheet.rollNumber,
        answerSheetRefId: sheet.id,
        answerSheetS3Key: sheet.s3Key,
        answerSheetChecksum: sheet.checksumSha256,
        answerKeyVersionId: publishedFinalKey.id,
        answerKeyVersion: publishedFinalKey.version,
        candidateScoreId: score.id,
        rawScore: score.rawScore,
        maxScore: score.maxScore,
        normalizedScore: computeNormalizedScore(
          score.rawScore,
          score.maxScore,
          normalizationEnabled
        ),
        correctCount: score.correctCount,
        incorrectCount: score.incorrectCount,
        unattemptedCount: score.unattemptedCount,
        droppedCount: score.droppedCount,
      });
    }
  }

  return {
    report: {
      eligible: reasons.length === 0,
      examId,
      reasons,
      checkedAt: currentTime.toISOString(),
      releaseAt: releaseAtDate.toISOString(),
      finalAnswerKeyVersionId: publishedFinalKey?.id ?? null,
      finalAnswerKeyVersion: publishedFinalKey?.version ?? null,
      confirmedCandidateCount: confirmedApps.length,
      uploadedSheetCount: sheets.length,
      scoredCandidateCount: currentScores.filter((s) => s.status === ScoringOutcomeStatus.SCORED)
        .length,
      scoringAlgorithmVersion: scoringVersion,
      normalizationVersion,
      normalizationEnabled,
    },
    examRef: examRef
      ? { sourceExamId: examRef.sourceExamId, examCode: examRef.examCode, title: examRef.title }
      : null,
    finalKey: publishedFinalKey
      ? { id: publishedFinalKey.id, version: publishedFinalKey.version }
      : null,
    candidates,
    releaseAtDate,
  };
}

export async function getPublicationEligibilityStatus(
  examId: string,
  options: { now?: ClockFn } = {}
): Promise<PublicationEligibilityReport> {
  const assessed = await assessEligibility(prisma, examId, { now: options.now });
  return assessed.report;
}

function buildSnapshotChecksum(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function upsertReadModelForPublication(
  tx: Prisma.TransactionClient,
  params: {
    examRef: { sourceExamId: string; examCode: string; title: string };
    publication: {
      id: string;
      publicationVersion: number;
      totalCandidates: number;
      scoringAlgorithmVersion: string;
      normalizationVersion: string;
      isCorrection: boolean;
      correctionReason: string | null;
      publishedAt: Date;
    };
    ranked: RankedMeritCandidate[];
  }
) {
  await tx.publishedResultReadModel.deleteMany({
    where: { examId: params.examRef.sourceExamId },
  });

  if (params.ranked.length === 0) {
    return;
  }

  await tx.publishedResultReadModel.createMany({
    data: params.ranked.map((r) => ({
      examId: params.examRef.sourceExamId,
      examCode: params.examRef.examCode,
      examTitle: params.examRef.title,
      publicationId: params.publication.id,
      publicationVersion: params.publication.publicationVersion,
      applicationId: r.applicationId,
      applicationNumber: r.applicationNumber,
      candidateId: r.candidateId,
      candidateName: r.candidateName,
      rollNumber: r.rollNumber,
      answerSheetS3Key: r.answerSheetS3Key,
      answerSheetChecksum: r.answerSheetChecksum,
      answerKeyVersionId: r.answerKeyVersionId,
      answerKeyVersion: r.answerKeyVersion,
      candidateScoreId: r.candidateScoreId,
      scoringAlgorithmVersion: params.publication.scoringAlgorithmVersion,
      normalizationVersion: params.publication.normalizationVersion,
      rawScore: r.rawScore,
      maxScore: r.maxScore,
      normalizedScore: r.normalizedScore,
      correctCount: r.correctCount,
      incorrectCount: r.incorrectCount,
      unattemptedCount: r.unattemptedCount,
      droppedCount: r.droppedCount,
      rank: r.rank,
      totalCandidates: params.publication.totalCandidates,
      isCorrection: params.publication.isCorrection,
      correctionReason: params.publication.correctionReason,
      publishedAt: params.publication.publishedAt,
    })),
  });
}

/**
 * Atomically validates publication eligibility, snapshots merit entries,
 * switches the active publication pointer, refreshes the read model, and emits
 * ResultPublished.v2 via the transactional outbox.
 */
export async function publishExamResults(
  actorId: string,
  input: {
    examId: string;
    answerKeyVersionId?: string;
    scoringAlgorithmVersion?: string;
    normalizationVersion?: string;
    normalizationEnabled?: boolean;
    releaseAt?: string;
    idempotencyKey?: string;
  },
  deps: { now?: ClockFn } = {}
) {
  const nowFn = deps.now ?? (() => new Date());

  return prisma.$transaction(async (tx) => {
    // Serialize concurrent publication attempts for the same exam inside PostgreSQL
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.examId}))`;

    if (input.idempotencyKey) {
      const existingByKey = await tx.resultPublication.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (existingByKey) {
        return { idempotent: true, publication: existingByKey };
      }
    }

    const existingActive = await tx.resultPublication.findFirst({
      where: { examId: input.examId, isActive: true },
    });

    const assessed = await assessEligibility(tx, input.examId, {
      answerKeyVersionId: input.answerKeyVersionId,
      scoringAlgorithmVersion: input.scoringAlgorithmVersion,
      normalizationVersion: input.normalizationVersion,
      normalizationEnabled: input.normalizationEnabled,
      releaseAtOverride: input.releaseAt,
      now: nowFn,
    });

    if (
      existingActive &&
      assessed.finalKey &&
      existingActive.answerKeyVersionId === assessed.finalKey.id &&
      existingActive.scoringAlgorithmVersion === assessed.report.scoringAlgorithmVersion &&
      existingActive.normalizationVersion === assessed.report.normalizationVersion
    ) {
      return { idempotent: true, publication: existingActive };
    }

    if (!assessed.report.eligible || !assessed.examRef || !assessed.finalKey) {
      throw new ResultServiceError(
        `Result publication blocked: ${assessed.report.reasons.join('; ')}`,
        409,
        { eligibility: assessed.report }
      );
    }

    const latestVersionRow = await tx.resultPublication.findFirst({
      where: { examId: input.examId },
      orderBy: [{ publicationVersion: 'desc' }],
      select: { publicationVersion: true, id: true },
    });
    const nextVersion = (latestVersionRow?.publicationVersion ?? 0) + 1;
    const publishedAt = nowFn();
    const publicationId = crypto.randomUUID();
    const ranked = rankMeritCandidates(assessed.candidates);

    const snapshotPayload = {
      examId: input.examId,
      examCode: assessed.examRef.examCode,
      publicationVersion: nextVersion,
      answerKeyVersionId: assessed.finalKey.id,
      answerKeyVersion: assessed.finalKey.version,
      scoringAlgorithmVersion: assessed.report.scoringAlgorithmVersion,
      normalizationVersion: assessed.report.normalizationVersion,
      tieBreakerRule: DEFAULT_TIE_BREAKER_RULE,
      entries: ranked.map((r) => ({
        rank: r.rank,
        applicationId: r.applicationId,
        applicationNumber: r.applicationNumber,
        rollNumber: r.rollNumber,
        candidateScoreId: r.candidateScoreId,
        answerSheetChecksum: r.answerSheetChecksum,
        rawScore: r.rawScore,
        normalizedScore: r.normalizedScore,
      })),
    };
    const snapshotChecksum = buildSnapshotChecksum(snapshotPayload);
    const idempotencyKey =
      input.idempotencyKey ?? `pub__${input.examId}__v${nextVersion}`;

    if (existingActive) {
      await tx.resultPublication.updateMany({
        where: { examId: input.examId, isActive: true },
        data: { isActive: false },
      });
      await tx.meritListEntry.updateMany({
        where: { examId: input.examId, isActive: true },
        data: { isActive: false },
      });
    }

    const publication = await tx.resultPublication.create({
      data: {
        id: publicationId,
        examId: input.examId,
        publicationVersion: nextVersion,
        answerKeyVersionId: assessed.finalKey.id,
        answerKeyVersion: assessed.finalKey.version,
        scoringAlgorithmVersion: assessed.report.scoringAlgorithmVersion,
        normalizationVersion: assessed.report.normalizationVersion,
        normalised: assessed.report.normalizationEnabled,
        tieBreakerRule: DEFAULT_TIE_BREAKER_RULE,
        totalCandidates: ranked.length,
        releaseAt: assessed.releaseAtDate,
        publishedAt,
        publishedBy: actorId,
        isActive: true,
        isCorrection: false,
        previousPublicationId: existingActive?.id ?? null,
        correctionReason: null,
        idempotencyKey,
        snapshotChecksum,
        snapshotPayload: snapshotPayload as unknown as Prisma.InputJsonValue,
      },
    });

    await tx.meritListEntry.createMany({
      data: ranked.map((r) => ({
        publicationId: publication.id,
        examId: input.examId,
        publicationVersion: nextVersion,
        applicationId: r.applicationId,
        applicationNumber: r.applicationNumber,
        candidateId: r.candidateId,
        candidateName: r.candidateName,
        rollNumber: r.rollNumber,
        answerSheetRefId: r.answerSheetRefId,
        answerSheetS3Key: r.answerSheetS3Key,
        answerSheetChecksum: r.answerSheetChecksum,
        answerKeyVersionId: r.answerKeyVersionId,
        answerKeyVersion: r.answerKeyVersion,
        candidateScoreId: r.candidateScoreId,
        scoringAlgorithmVersion: assessed.report.scoringAlgorithmVersion,
        normalizationVersion: assessed.report.normalizationVersion,
        rawScore: r.rawScore,
        maxScore: r.maxScore,
        normalizedScore: r.normalizedScore,
        correctCount: r.correctCount,
        incorrectCount: r.incorrectCount,
        unattemptedCount: r.unattemptedCount,
        droppedCount: r.droppedCount,
        rank: r.rank,
        isActive: true,
      })),
    });

    await upsertReadModelForPublication(tx, {
      examRef: assessed.examRef,
      publication,
      ranked,
    });

    await tx.resultPublicationAuditLog.create({
      data: {
        examId: input.examId,
        publicationId: publication.id,
        action: 'PUBLISHED',
        actorId,
        reason: 'Initial/active exam result publication',
        details: {
          publicationVersion: nextVersion,
          answerKeyVersionId: assessed.finalKey.id,
          totalCandidates: ranked.length,
          snapshotChecksum,
        },
      },
    });

    const recipients: ResultPublishedRecipientSnapshot[] = ranked.map((r) => ({
      applicationId: r.applicationId,
      applicationNumber: r.applicationNumber,
      candidateId: r.candidateId,
      candidateName: r.candidateName,
      ...(r.candidateEmail ? { email: r.candidateEmail } : {}),
      ...(r.candidatePhone ? { phone: r.candidatePhone } : {}),
      rollNumber: r.rollNumber,
      rank: r.rank,
      rawScore: r.rawScore,
      normalizedScore: r.normalizedScore,
    }));

    const event = createEventEnvelope({
      eventType: EVENT_TYPES.RESULT_PUBLISHED,
      eventVersion: 2,
      aggregateId: input.examId,
      aggregateSequence: nextVersion,
      correlationId: publication.id,
      occurredAt: publishedAt.toISOString(),
      payload: {
        publicationId: publication.id,
        examId: input.examId,
        examCode: assessed.examRef.examCode,
        examTitle: assessed.examRef.title,
        answerKeyVersionId: assessed.finalKey.id,
        meritListVersion: nextVersion,
        publicationVersion: nextVersion,
        totalCandidates: ranked.length,
        normalised: assessed.report.normalizationEnabled,
        scoringAlgorithmVersion: assessed.report.scoringAlgorithmVersion,
        normalizationVersion: assessed.report.normalizationVersion,
        releaseAt: assessed.releaseAtDate.toISOString(),
        publishedAt: publishedAt.toISOString(),
        isCorrection: false,
        previousPublicationId: existingActive?.id ?? null,
        correctionReason: null,
        correctedBy: null,
        departmentNotificationRequired: false,
        recipients,
      },
    });

    await enqueueOutboxEvent(tx, {
      aggregateType: 'ResultPublication',
      event,
    });

    return { idempotent: false, publication, outboxEventId: event.eventId };
  });
}

/**
 * Controlled correction of an already published exam result. Preserves the old
 * publication snapshot permanently, creates a new immutable publication version,
 * updates active pointers/read model atomically, logs audit, and emits
 * ResultPublished.v2 (isCorrection=true, departmentNotificationRequired=true).
 */
export async function correctPublishedResult(
  actorId: string,
  examId: string,
  input: {
    correctionReason: string;
    answerKeyVersionId?: string;
    scoringAlgorithmVersion?: string;
    normalizationVersion?: string;
    normalizationEnabled?: boolean;
    idempotencyKey?: string;
  },
  deps: { now?: ClockFn } = {}
) {
  const nowFn = deps.now ?? (() => new Date());

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${examId}))`;

    if (input.idempotencyKey) {
      const existingByKey = await tx.resultPublication.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (existingByKey) {
        return { idempotent: true, publication: existingByKey };
      }
    }

    const previousActive = await tx.resultPublication.findFirst({
      where: { examId, isActive: true },
    });
    if (!previousActive) {
      throw new ResultServiceError(
        'Cannot issue correction: no active published result exists for this exam',
        404
      );
    }

    const assessed = await assessEligibility(tx, examId, {
      answerKeyVersionId: input.answerKeyVersionId,
      scoringAlgorithmVersion: input.scoringAlgorithmVersion,
      normalizationVersion: input.normalizationVersion,
      normalizationEnabled: input.normalizationEnabled ?? previousActive.normalised,
      releaseAtOverride: previousActive.releaseAt.toISOString(),
      now: nowFn,
    });

    if (!assessed.report.eligible || !assessed.examRef || !assessed.finalKey) {
      throw new ResultServiceError(
        `Result correction blocked: ${assessed.report.reasons.join('; ')}`,
        409,
        { eligibility: assessed.report }
      );
    }

    const nextVersion = previousActive.publicationVersion + 1;
    const publishedAt = nowFn();
    const publicationId = crypto.randomUUID();
    const ranked = rankMeritCandidates(assessed.candidates);

    const snapshotPayload = {
      examId,
      examCode: assessed.examRef.examCode,
      publicationVersion: nextVersion,
      previousPublicationId: previousActive.id,
      correctionReason: input.correctionReason,
      correctedBy: actorId,
      answerKeyVersionId: assessed.finalKey.id,
      answerKeyVersion: assessed.finalKey.version,
      scoringAlgorithmVersion: assessed.report.scoringAlgorithmVersion,
      normalizationVersion: assessed.report.normalizationVersion,
      entries: ranked.map((r) => ({
        rank: r.rank,
        applicationId: r.applicationId,
        applicationNumber: r.applicationNumber,
        rollNumber: r.rollNumber,
        candidateScoreId: r.candidateScoreId,
        rawScore: r.rawScore,
        normalizedScore: r.normalizedScore,
      })),
    };
    const snapshotChecksum = buildSnapshotChecksum(snapshotPayload);
    const idempotencyKey =
      input.idempotencyKey ?? `corr__${examId}__v${nextVersion}`;

    await tx.resultPublication.updateMany({
      where: { examId, isActive: true },
      data: { isActive: false },
    });
    await tx.meritListEntry.updateMany({
      where: { examId, isActive: true },
      data: { isActive: false },
    });

    const publication = await tx.resultPublication.create({
      data: {
        id: publicationId,
        examId,
        publicationVersion: nextVersion,
        answerKeyVersionId: assessed.finalKey.id,
        answerKeyVersion: assessed.finalKey.version,
        scoringAlgorithmVersion: assessed.report.scoringAlgorithmVersion,
        normalizationVersion: assessed.report.normalizationVersion,
        normalised: assessed.report.normalizationEnabled,
        tieBreakerRule: DEFAULT_TIE_BREAKER_RULE,
        totalCandidates: ranked.length,
        releaseAt: previousActive.releaseAt,
        publishedAt,
        publishedBy: actorId,
        isActive: true,
        isCorrection: true,
        previousPublicationId: previousActive.id,
        correctionReason: input.correctionReason,
        idempotencyKey,
        snapshotChecksum,
        snapshotPayload: snapshotPayload as unknown as Prisma.InputJsonValue,
      },
    });

    await tx.meritListEntry.createMany({
      data: ranked.map((r) => ({
        publicationId: publication.id,
        examId,
        publicationVersion: nextVersion,
        applicationId: r.applicationId,
        applicationNumber: r.applicationNumber,
        candidateId: r.candidateId,
        candidateName: r.candidateName,
        rollNumber: r.rollNumber,
        answerSheetRefId: r.answerSheetRefId,
        answerSheetS3Key: r.answerSheetS3Key,
        answerSheetChecksum: r.answerSheetChecksum,
        answerKeyVersionId: r.answerKeyVersionId,
        answerKeyVersion: r.answerKeyVersion,
        candidateScoreId: r.candidateScoreId,
        scoringAlgorithmVersion: assessed.report.scoringAlgorithmVersion,
        normalizationVersion: assessed.report.normalizationVersion,
        rawScore: r.rawScore,
        maxScore: r.maxScore,
        normalizedScore: r.normalizedScore,
        correctCount: r.correctCount,
        incorrectCount: r.incorrectCount,
        unattemptedCount: r.unattemptedCount,
        droppedCount: r.droppedCount,
        rank: r.rank,
        isActive: true,
      })),
    });

    await upsertReadModelForPublication(tx, {
      examRef: assessed.examRef,
      publication,
      ranked,
    });

    await tx.resultPublicationAuditLog.create({
      data: {
        examId,
        publicationId: publication.id,
        action: 'CORRECTED',
        actorId,
        reason: input.correctionReason,
        details: {
          previousPublicationId: previousActive.id,
          previousVersion: previousActive.publicationVersion,
          newVersion: nextVersion,
          answerKeyVersionId: assessed.finalKey.id,
          snapshotChecksum,
        },
      },
    });

    const recipients: ResultPublishedRecipientSnapshot[] = ranked.map((r) => ({
      applicationId: r.applicationId,
      applicationNumber: r.applicationNumber,
      candidateId: r.candidateId,
      candidateName: r.candidateName,
      ...(r.candidateEmail ? { email: r.candidateEmail } : {}),
      ...(r.candidatePhone ? { phone: r.candidatePhone } : {}),
      rollNumber: r.rollNumber,
      rank: r.rank,
      rawScore: r.rawScore,
      normalizedScore: r.normalizedScore,
    }));

    const event = createEventEnvelope({
      eventType: EVENT_TYPES.RESULT_PUBLISHED,
      eventVersion: 2,
      aggregateId: examId,
      aggregateSequence: nextVersion,
      correlationId: publication.id,
      occurredAt: publishedAt.toISOString(),
      payload: {
        publicationId: publication.id,
        examId,
        examCode: assessed.examRef.examCode,
        examTitle: assessed.examRef.title,
        answerKeyVersionId: assessed.finalKey.id,
        meritListVersion: nextVersion,
        publicationVersion: nextVersion,
        totalCandidates: ranked.length,
        normalised: assessed.report.normalizationEnabled,
        scoringAlgorithmVersion: assessed.report.scoringAlgorithmVersion,
        normalizationVersion: assessed.report.normalizationVersion,
        releaseAt: previousActive.releaseAt.toISOString(),
        publishedAt: publishedAt.toISOString(),
        isCorrection: true,
        previousPublicationId: previousActive.id,
        correctionReason: input.correctionReason,
        correctedBy: actorId,
        departmentNotificationRequired: true,
        recipients,
      },
    });

    await enqueueOutboxEvent(tx, {
      aggregateType: 'ResultPublication',
      event,
    });

    return { idempotent: false, publication, previousPublication: previousActive, outboxEventId: event.eventId };
  });
}

/**
 * Repeatable, side-effect-free read-model projection rebuild from durable
 * ResultPublication + MeritListEntry history. Emits ZERO outbox notifications
 * and preserves all historical publications.
 */
export async function rebuildPublishedResultReadModel(actorId: string, examId?: string) {
  return prisma.$transaction(async (tx) => {
    const activePublications = await tx.resultPublication.findMany({
      where: {
        isActive: true,
        ...(examId ? { examId } : {}),
      },
      include: {
        meritEntries: { orderBy: [{ rank: 'asc' }] },
      },
    });

    if (examId) {
      await tx.publishedResultReadModel.deleteMany({ where: { examId } });
    } else {
      await tx.publishedResultReadModel.deleteMany({});
    }

    let rebuiltEntries = 0;
    for (const pub of activePublications) {
      const examRef = await tx.examRef.findUnique({ where: { sourceExamId: pub.examId } });
      if (!examRef || pub.meritEntries.length === 0) {
        continue;
      }

      await tx.publishedResultReadModel.createMany({
        data: pub.meritEntries.map((m) => ({
          examId: pub.examId,
          examCode: examRef.examCode,
          examTitle: examRef.title,
          publicationId: pub.id,
          publicationVersion: pub.publicationVersion,
          applicationId: m.applicationId,
          applicationNumber: m.applicationNumber,
          candidateId: m.candidateId,
          candidateName: m.candidateName,
          rollNumber: m.rollNumber,
          answerSheetS3Key: m.answerSheetS3Key,
          answerSheetChecksum: m.answerSheetChecksum,
          answerKeyVersionId: m.answerKeyVersionId,
          answerKeyVersion: m.answerKeyVersion,
          candidateScoreId: m.candidateScoreId,
          scoringAlgorithmVersion: m.scoringAlgorithmVersion,
          normalizationVersion: m.normalizationVersion,
          rawScore: m.rawScore,
          maxScore: m.maxScore,
          normalizedScore: m.normalizedScore,
          correctCount: m.correctCount,
          incorrectCount: m.incorrectCount,
          unattemptedCount: m.unattemptedCount,
          droppedCount: m.droppedCount,
          rank: m.rank,
          totalCandidates: pub.totalCandidates,
          isCorrection: pub.isCorrection,
          correctionReason: pub.correctionReason,
          publishedAt: pub.publishedAt,
        })),
      });

      rebuiltEntries += pub.meritEntries.length;
      await tx.resultPublicationAuditLog.create({
        data: {
          examId: pub.examId,
          publicationId: pub.id,
          action: 'PROJECTION_REBUILT',
          actorId,
          reason: 'Read-model rebuilt from durable publication snapshot',
          details: { rebuiltEntries: pub.meritEntries.length, notificationsEmitted: 0 },
        },
      });
    }

    return {
      rebuiltPublications: activePublications.length,
      rebuiltEntries,
      notificationsEmitted: 0,
    };
  });
}

export async function getPublishedResultForCandidate(
  candidateId: string,
  applicationId: string
) {
  const row = await prisma.publishedResultReadModel.findUnique({
    where: { applicationId },
  });
  if (!row) {
    throw new ResultServiceError('Published result not found for this application', 404);
  }
  if (row.candidateId !== candidateId) {
    throw new ResultServiceError('Forbidden: you do not own this published result', 403);
  }

  return row;
}

export async function listMyPublishedResults(candidateId: string) {
  return prisma.publishedResultReadModel.findMany({
    where: { candidateId },
    orderBy: [{ publishedAt: 'desc' }],
  });
}

export async function getPublishedMeritList(
  examId: string,
  pagination: { page: number; pageSize: number }
) {
  const activePub = await prisma.resultPublication.findFirst({
    where: { examId, isActive: true },
  });
  if (!activePub) {
    throw new ResultServiceError('No active published result found for this exam', 404);
  }

  const skip = (pagination.page - 1) * pagination.pageSize;
  const [total, entries] = await Promise.all([
    prisma.publishedResultReadModel.count({
      where: { examId, publicationId: activePub.id },
    }),
    prisma.publishedResultReadModel.findMany({
      where: { examId, publicationId: activePub.id },
      orderBy: [{ rank: 'asc' }],
      skip,
      take: pagination.pageSize,
    }),
  ]);

  return {
    publication: activePub,
    pagination: {
      page: pagination.page,
      pageSize: pagination.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pagination.pageSize)),
    },
    entries,
  };
}

export async function getPublicationHistory(examId: string) {
  const [publications, auditLogs] = await Promise.all([
    prisma.resultPublication.findMany({
      where: { examId },
      orderBy: [{ publicationVersion: 'desc' }],
    }),
    prisma.resultPublicationAuditLog.findMany({
      where: { examId },
      orderBy: [{ createdAt: 'desc' }],
    }),
  ]);

  return { examId, publications, auditLogs };
}
