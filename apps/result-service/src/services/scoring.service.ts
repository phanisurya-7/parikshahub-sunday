import crypto from 'crypto';
import { JobsOptions, Queue, UnrecoverableError } from 'bullmq';
import {
  AnswerKeyStatus,
  Prisma,
  ScoringJobStatus,
  ScoringOutcomeStatus,
} from '../../generated/prisma';
import { createEventEnvelope, EVENT_TYPES, QUEUE_NAMES } from '../config/contracts';
import { defaultResultStorage, ResultObjectStorageAdapter } from '../config/minio';
import { prisma } from '../config/prisma';
import { redisConnectionOptions } from '../config/redis';
import { enqueueOutboxEvent } from '../outbox/writer';
import { AnswerKeyQuestionConfig } from '../validators/result.validator';

export class ResultServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ResultServiceError';
  }
}

export interface ScoreSheetJobPayload {
  jobType: 'SCORE_ANSWER_SHEET';
  scoringJobId: string;
  examId: string;
  applicationId: string;
  answerSheetRefId: string;
  answerKeyVersionId: string;
  scoringVersion: number;
  correlationId: string;
  triggerReason: string;
}

export interface ScoringQueueLike {
  add(name: string, data: unknown, opts?: JobsOptions): Promise<unknown>;
  close(): Promise<void>;
}

export interface QuestionEvaluationItem {
  questionId: string;
  selectedOption: string | null;
  correctOptions: string[];
  outcome: 'CORRECT' | 'INCORRECT' | 'UNATTEMPTED' | 'DROPPED';
  marksAwarded: number;
}

export type SheetEvaluationResult =
  | {
      outcome: 'SCORED';
      rawScore: number;
      maxScore: number;
      correctCount: number;
      incorrectCount: number;
      unattemptedCount: number;
      droppedCount: number;
      questionBreakdown: QuestionEvaluationItem[];
    }
  | {
      outcome: 'MANUAL_REVIEW_REQUIRED';
      reason: string;
    };

function roundScore(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Builds a BullMQ v5 safe deterministic jobId (no colons).
 */
export function buildScoringBullMqJobId(
  examId: string,
  applicationId: string,
  answerKeyVersionId: string,
  scoringVersion = 1
): string {
  return `score__${examId}__${applicationId}__akv${answerKeyVersionId}__v${scoringVersion}`;
}

/**
 * Deterministically evaluates an answer-sheet payload downloaded from Silo against
 * a specific immutable AnswerKeyVersion configuration. Unreadable sheets route cleanly
 * to MANUAL_REVIEW_REQUIRED without throwing or mis-scoring.
 */
export function evaluateAnswerSheet(
  questions: AnswerKeyQuestionConfig[],
  sheetBuffer: Buffer
): SheetEvaluationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(sheetBuffer.toString('utf8'));
  } catch {
    return {
      outcome: 'MANUAL_REVIEW_REQUIRED',
      reason: 'Binary or non-JSON scan requires manual OMR extraction/verification',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      outcome: 'MANUAL_REVIEW_REQUIRED',
      reason: 'Parsed answer-sheet payload is not a structured OMR response object',
    };
  }

  const record = parsed as Record<string, unknown>;
  if (record.unreadable === true) {
    const detail =
      typeof record.reason === 'string' && record.reason.trim().length > 0
        ? record.reason.trim()
        : 'Answer sheet flagged as unreadable by OMR scanner';
    return {
      outcome: 'MANUAL_REVIEW_REQUIRED',
      reason: detail.slice(0, 480),
    };
  }

  if (
    !record.responses ||
    typeof record.responses !== 'object' ||
    Array.isArray(record.responses)
  ) {
    return {
      outcome: 'MANUAL_REVIEW_REQUIRED',
      reason: 'Missing structured OMR responses map; manual review required',
    };
  }

  const responses = record.responses as Record<string, unknown>;
  let rawScore = 0;
  let maxScore = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let unattemptedCount = 0;
  let droppedCount = 0;
  const questionBreakdown: QuestionEvaluationItem[] = [];

  for (const q of questions) {
    maxScore += q.isDropped && q.droppedFullMarks === false ? 0 : q.marksPerCorrect;

    const rawSelection = responses[q.questionId];
    const selectedOption =
      typeof rawSelection === 'string' && rawSelection.trim().length > 0
        ? rawSelection.trim()
        : null;

    if (q.isDropped) {
      droppedCount += 1;
      const marks = q.droppedFullMarks === false ? 0 : q.marksPerCorrect;
      rawScore += marks;
      questionBreakdown.push({
        questionId: q.questionId,
        selectedOption,
        correctOptions: q.correctOptions,
        outcome: 'DROPPED',
        marksAwarded: roundScore(marks),
      });
      continue;
    }

    if (!selectedOption) {
      unattemptedCount += 1;
      const marks = q.marksPerUnattempted ?? 0;
      rawScore += marks;
      questionBreakdown.push({
        questionId: q.questionId,
        selectedOption: null,
        correctOptions: q.correctOptions,
        outcome: 'UNATTEMPTED',
        marksAwarded: roundScore(marks),
      });
      continue;
    }

    if (q.correctOptions.includes(selectedOption)) {
      correctCount += 1;
      rawScore += q.marksPerCorrect;
      questionBreakdown.push({
        questionId: q.questionId,
        selectedOption,
        correctOptions: q.correctOptions,
        outcome: 'CORRECT',
        marksAwarded: roundScore(q.marksPerCorrect),
      });
    } else {
      incorrectCount += 1;
      const deduction = -Math.abs(q.negativeMarksPerWrong ?? 0);
      rawScore += deduction;
      questionBreakdown.push({
        questionId: q.questionId,
        selectedOption,
        correctOptions: q.correctOptions,
        outcome: 'INCORRECT',
        marksAwarded: roundScore(deduction),
      });
    }
  }

  return {
    outcome: 'SCORED',
    rawScore: roundScore(rawScore),
    maxScore: roundScore(maxScore),
    correctCount,
    incorrectCount,
    unattemptedCount,
    droppedCount,
    questionBreakdown,
  };
}

/**
 * Enqueues deterministic scoring jobs for all valid answer sheets of an exam
 * (or a subset of applicationIds) against a specific AnswerKeyVersion.
 */
export async function enqueueScoringJobsForExam(params: {
  examId: string;
  answerKeyVersionId: string;
  triggerReason: string;
  applicationIds?: string[];
  forceNewScoringRun?: boolean;
  queue?: ScoringQueueLike;
}): Promise<{ enqueued: number; skippedExisting: number; jobs: Array<{ id: string; bullmqJobId: string; applicationId: string }> }> {
  const keyVersion = await prisma.answerKeyVersion.findUnique({
    where: { id: params.answerKeyVersionId },
  });
  if (!keyVersion || keyVersion.examId !== params.examId) {
    throw new ResultServiceError('Answer key version not found for this exam', 404);
  }
  if (keyVersion.status !== AnswerKeyStatus.PUBLISHED) {
    throw new ResultServiceError('Only PUBLISHED answer key versions can score sheets', 409);
  }

  const sheets = await prisma.answerSheetRef.findMany({
    where: {
      examId: params.examId,
      ...(params.applicationIds ? { applicationId: { in: params.applicationIds } } : {}),
    },
    orderBy: [{ uploadedAt: 'asc' }],
  });

  if (sheets.length === 0) {
    return { enqueued: 0, skippedExisting: 0, jobs: [] };
  }

  let ownQueue: Queue | null = null;
  const targetQueue: ScoringQueueLike =
    params.queue ??
    (ownQueue = new Queue(process.env.SCORING_QUEUE_NAME ?? QUEUE_NAMES.SCORING_JOBS, {
      connection: redisConnectionOptions,
    }));

  const createdJobs: Array<{ id: string; bullmqJobId: string; applicationId: string }> = [];
  let skippedExisting = 0;

  try {
    for (const sheet of sheets) {
      let scoringVersion = 1;
      if (params.forceNewScoringRun) {
        const latestRun = await prisma.candidateScore.findFirst({
          where: {
            applicationId: sheet.applicationId,
            answerKeyVersionId: keyVersion.id,
          },
          orderBy: [{ scoringVersion: 'desc' }],
          select: { scoringVersion: true },
        });
        const latestJobCount = await prisma.scoringJob.count({
          where: {
            applicationId: sheet.applicationId,
            answerKeyVersionId: keyVersion.id,
          },
        });
        scoringVersion = Math.max(latestRun?.scoringVersion ?? 0, latestJobCount) + 1;
      }

      const bullmqJobId = buildScoringBullMqJobId(
        params.examId,
        sheet.applicationId,
        keyVersion.id,
        scoringVersion
      );

      const existingJob = await prisma.scoringJob.findUnique({
        where: { bullmqJobId },
      });
      if (existingJob) {
        skippedExisting += 1;
        continue;
      }

      const correlationId = crypto.randomUUID();
      let jobRow;
      try {
        jobRow = await prisma.scoringJob.create({
          data: {
            examId: params.examId,
            applicationId: sheet.applicationId,
            answerSheetRefId: sheet.id,
            answerKeyVersionId: keyVersion.id,
            bullmqJobId,
            correlationId,
            triggerReason: params.triggerReason.slice(0, 200),
            status: ScoringJobStatus.QUEUED,
          },
        });
      } catch (err) {
        if (
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          (err as { code?: string }).code === 'P2002'
        ) {
          skippedExisting += 1;
          continue;
        }
        throw err;
      }

      const payload: ScoreSheetJobPayload = {
        jobType: 'SCORE_ANSWER_SHEET',
        scoringJobId: jobRow.id,
        examId: params.examId,
        applicationId: sheet.applicationId,
        answerSheetRefId: sheet.id,
        answerKeyVersionId: keyVersion.id,
        scoringVersion,
        correlationId,
        triggerReason: params.triggerReason,
      };

      await targetQueue.add('SCORE_ANSWER_SHEET', payload, {
        jobId: bullmqJobId,
        attempts: 5,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      });

      createdJobs.push({
        id: jobRow.id,
        bullmqJobId,
        applicationId: sheet.applicationId,
      });
    }
  } finally {
    if (ownQueue) {
      await ownQueue.close();
    }
  }

  return {
    enqueued: createdJobs.length,
    skippedExisting,
    jobs: createdJobs,
  };
}

/**
 * Processes a single answer-sheet scoring job idempotently, downloading and
 * verifying the immutable Silo file, preserving prior historical score rows,
 * and emitting AnswerSheetScored.v1 via result_db.outbox_events.
 */
export async function processScoringJob(
  payload: ScoreSheetJobPayload,
  options: {
    storage?: ResultObjectStorageAdapter;
    logger?: Pick<Console, 'log' | 'warn' | 'error'>;
  } = {}
): Promise<{
  status: 'scored' | 'manual_review' | 'duplicate_skipped';
  candidateScoreId: string | null;
}> {
  const storage = options.storage ?? defaultResultStorage;
  const logger = options.logger ?? console;

  const jobRecord = await prisma.scoringJob.findUnique({
    where: { id: payload.scoringJobId },
  });
  if (!jobRecord) {
    throw new UnrecoverableError(`ScoringJob ${payload.scoringJobId} not found`);
  }

  // Idempotency guard: if this job OR target (applicationId, keyVersionId, scoringVersion)
  // already produced a score record, skip cleanly without side effects.
  const existingScore = await prisma.candidateScore.findUnique({
    where: {
      applicationId_answerKeyVersionId_scoringVersion: {
        applicationId: payload.applicationId,
        answerKeyVersionId: payload.answerKeyVersionId,
        scoringVersion: payload.scoringVersion,
      },
    },
  });

  if (existingScore) {
    if (
      jobRecord.status !== ScoringJobStatus.COMPLETED &&
      jobRecord.status !== ScoringJobStatus.MANUAL_REVIEW_REQUIRED
    ) {
      await prisma.scoringJob.update({
        where: { id: jobRecord.id },
        data: {
          status:
            existingScore.status === ScoringOutcomeStatus.MANUAL_REVIEW_REQUIRED
              ? ScoringJobStatus.MANUAL_REVIEW_REQUIRED
              : ScoringJobStatus.COMPLETED,
          candidateScoreId: existingScore.id,
          completedAt: existingScore.scoredAt,
          lastError: null,
        },
      });
    }
    return { status: 'duplicate_skipped', candidateScoreId: existingScore.id };
  }

  const claimed = await prisma.scoringJob.updateMany({
    where: {
      id: jobRecord.id,
      status: { notIn: [ScoringJobStatus.COMPLETED, ScoringJobStatus.MANUAL_REVIEW_REQUIRED] },
    },
    data: {
      status: ScoringJobStatus.RUNNING,
      attempts: { increment: 1 },
      startedAt: jobRecord.startedAt ?? new Date(),
    },
  });

  if (claimed.count === 0) {
    const doneScore = await prisma.candidateScore.findUnique({
      where: {
        applicationId_answerKeyVersionId_scoringVersion: {
          applicationId: payload.applicationId,
          answerKeyVersionId: payload.answerKeyVersionId,
          scoringVersion: payload.scoringVersion,
        },
      },
      select: { id: true },
    });
    return { status: 'duplicate_skipped', candidateScoreId: doneScore?.id ?? jobRecord.candidateScoreId };
  }

  try {
    const [sheetRef, keyVersion, appRef] = await Promise.all([
      prisma.answerSheetRef.findUnique({ where: { id: payload.answerSheetRefId } }),
      prisma.answerKeyVersion.findUnique({ where: { id: payload.answerKeyVersionId } }),
      prisma.confirmedApplicationRef.findUnique({
        where: { applicationId: payload.applicationId },
      }),
    ]);

    if (!sheetRef || !keyVersion || !appRef) {
      throw new UnrecoverableError(
        `Missing prerequisite reference for scoring application ${payload.applicationId}`
      );
    }

    const sheetBuffer = await storage.getObjectBuffer(sheetRef.s3Bucket, sheetRef.s3Key);
    const actualSha256 = crypto.createHash('sha256').update(sheetBuffer).digest('hex').toLowerCase();
    if (actualSha256 !== sheetRef.checksumSha256.toLowerCase()) {
      throw new Error(
        `Transient or corrupted Silo read: SHA-256 mismatch (expected ${sheetRef.checksumSha256}, got ${actualSha256})`
      );
    }

    const questions = keyVersion.questions as unknown as AnswerKeyQuestionConfig[];
    const evalResult = evaluateAnswerSheet(questions, sheetBuffer);
    const scoredAt = new Date();
    const scoreId = crypto.randomUUID();

    const committed = await prisma.$transaction(async (tx) => {
      // Preserve ALL prior historical scores by flipping isCurrent=false rather than overwriting!
      await tx.candidateScore.updateMany({
        where: {
          examId: payload.examId,
          applicationId: payload.applicationId,
          isCurrent: true,
        },
        data: { isCurrent: false },
      });

      if (evalResult.outcome === 'MANUAL_REVIEW_REQUIRED') {
        const scoreRow = await tx.candidateScore.create({
          data: {
            id: scoreId,
            examId: payload.examId,
            applicationId: payload.applicationId,
            candidateId: appRef.candidateId,
            rollNumber: sheetRef.rollNumber,
            answerSheetRefId: sheetRef.id,
            answerKeyVersionId: keyVersion.id,
            scoringVersion: payload.scoringVersion,
            status: ScoringOutcomeStatus.MANUAL_REVIEW_REQUIRED,
            rawScore: 0,
            maxScore: roundScore(
              questions.reduce(
                (acc, q) => acc + (q.isDropped && q.droppedFullMarks === false ? 0 : q.marksPerCorrect),
                0
              )
            ),
            correctCount: 0,
            incorrectCount: 0,
            unattemptedCount: keyVersion.totalQuestions,
            droppedCount: 0,
            questionBreakdown: [],
            manualReviewReason: evalResult.reason,
            isCurrent: true,
            scoredAt,
          },
        });

        await tx.scoringJob.update({
          where: { id: jobRecord.id },
          data: {
            status: ScoringJobStatus.MANUAL_REVIEW_REQUIRED,
            candidateScoreId: scoreRow.id,
            completedAt: scoredAt,
            lastError: evalResult.reason,
          },
        });

        return { outcome: 'manual_review' as const, scoreRow };
      }

      const scoreRow = await tx.candidateScore.create({
        data: {
          id: scoreId,
          examId: payload.examId,
          applicationId: payload.applicationId,
          candidateId: appRef.candidateId,
          rollNumber: sheetRef.rollNumber,
          answerSheetRefId: sheetRef.id,
          answerKeyVersionId: keyVersion.id,
          scoringVersion: payload.scoringVersion,
          status: ScoringOutcomeStatus.SCORED,
          rawScore: evalResult.rawScore,
          maxScore: evalResult.maxScore,
          correctCount: evalResult.correctCount,
          incorrectCount: evalResult.incorrectCount,
          unattemptedCount: evalResult.unattemptedCount,
          droppedCount: evalResult.droppedCount,
          questionBreakdown: evalResult.questionBreakdown as unknown as Prisma.InputJsonValue,
          isCurrent: true,
          scoredAt,
        },
      });

      await tx.scoringJob.update({
        where: { id: jobRecord.id },
        data: {
          status: ScoringJobStatus.COMPLETED,
          candidateScoreId: scoreRow.id,
          completedAt: scoredAt,
          lastError: null,
        },
      });

      const scoredEvent = createEventEnvelope({
        eventType: EVENT_TYPES.ANSWER_SHEET_SCORED,
        aggregateId: scoreRow.id,
        correlationId: payload.correlationId,
        occurredAt: scoredAt.toISOString(),
        payload: {
          scoreId: scoreRow.id,
          examId: payload.examId,
          applicationId: payload.applicationId,
          answerKeyVersionId: keyVersion.id,
          rawScore: evalResult.rawScore,
          correctCount: evalResult.correctCount,
          incorrectCount: evalResult.incorrectCount,
          unattemptedCount: evalResult.unattemptedCount,
          scoredAt: scoredAt.toISOString(),
        },
      });

      await enqueueOutboxEvent(tx, {
        aggregateType: 'CandidateScore',
        event: scoredEvent,
      });

      return { outcome: 'scored' as const, scoreRow };
    });

    logger.log(
      `[scoring-worker] Processed applicationId=${payload.applicationId} keyVersion=${keyVersion.version} outcome=${committed.outcome} scoreId=${committed.scoreRow.id}`
    );

    return {
      status: committed.outcome,
      candidateScoreId: committed.scoreRow.id,
    };
  } catch (err) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === 'P2002'
    ) {
      const winner = await prisma.candidateScore.findUnique({
        where: {
          applicationId_answerKeyVersionId_scoringVersion: {
            applicationId: payload.applicationId,
            answerKeyVersionId: payload.answerKeyVersionId,
            scoringVersion: payload.scoringVersion,
          },
        },
      });
      if (winner) {
        return { status: 'duplicate_skipped', candidateScoreId: winner.id };
      }
    }

    const errMsg = err instanceof Error ? err.message : String(err);
    await prisma.scoringJob
      .updateMany({
        where: {
          id: jobRecord.id,
          status: { notIn: [ScoringJobStatus.COMPLETED, ScoringJobStatus.MANUAL_REVIEW_REQUIRED] },
        },
        data: {
          status:
            err instanceof UnrecoverableError ? ScoringJobStatus.FAILED : ScoringJobStatus.QUEUED,
          lastError: errMsg.slice(0, 500),
        },
      })
      .catch(() => {});
    throw err;
  }
}

export async function getCandidateScoreHistory(candidateId: string, applicationId: string) {
  const appRef = await prisma.confirmedApplicationRef.findUnique({
    where: { applicationId },
  });
  if (!appRef) {
    throw new ResultServiceError('Application reference not found', 404);
  }
  if (appRef.candidateId !== candidateId) {
    throw new ResultServiceError('Forbidden: you do not own this application', 403);
  }

  const scores = await prisma.candidateScore.findMany({
    where: { applicationId },
    include: {
      answerKeyVersion: {
        select: { id: true, version: true, isFinal: true, status: true, publishedAt: true },
      },
    },
    orderBy: [{ scoredAt: 'desc' }],
  });

  const currentScore = scores.find((s) => s.isCurrent) ?? null;
  return { currentScore, history: scores };
}

export async function listMyScores(candidateId: string) {
  return prisma.candidateScore.findMany({
    where: { candidateId, isCurrent: true },
    include: {
      answerKeyVersion: {
        select: { id: true, version: true, isFinal: true, status: true, publishedAt: true },
      },
    },
    orderBy: [{ scoredAt: 'desc' }],
  });
}

export async function listAdminScores(filters: {
  examId?: string;
  status?: ScoringOutcomeStatus;
  onlyCurrent?: boolean;
}) {
  return prisma.candidateScore.findMany({
    where: {
      ...(filters.examId ? { examId: filters.examId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.onlyCurrent !== undefined ? { isCurrent: filters.onlyCurrent } : {}),
    },
    include: {
      answerKeyVersion: {
        select: { id: true, version: true, isFinal: true, status: true },
      },
    },
    orderBy: [{ scoredAt: 'desc' }],
  });
}

export async function listScoringJobs(filters: {
  examId?: string;
  applicationId?: string;
  status?: ScoringJobStatus;
}) {
  return prisma.scoringJob.findMany({
    where: {
      ...(filters.examId ? { examId: filters.examId } : {}),
      ...(filters.applicationId ? { applicationId: filters.applicationId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
    },
    orderBy: [{ queuedAt: 'desc' }],
  });
}
