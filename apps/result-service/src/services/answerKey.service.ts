import { z } from 'zod';
import { AnswerKeyStatus, Prisma } from '../../generated/prisma';
import { createEventEnvelope, EVENT_TYPES } from '../config/contracts';
import { prisma } from '../config/prisma';
import { enqueueOutboxEvent } from '../outbox/writer';
import {
  createAnswerKeySchema,
  rescoreExamSchema,
  reviseAnswerKeySchema,
} from '../validators/result.validator';
import {
  enqueueScoringJobsForExam,
  ResultServiceError,
  ScoringQueueLike,
} from './scoring.service';

export type CreateAnswerKeyInput = z.infer<typeof createAnswerKeySchema>;
export type ReviseAnswerKeyInput = z.infer<typeof reviseAnswerKeySchema>;
export type RescoreExamInput = z.infer<typeof rescoreExamSchema>;

/**
 * Creates a new DRAFT answer key version for an exam synced to ExamRef.
 */
export async function createAnswerKeyDraft(input: CreateAnswerKeyInput) {
  const examRef = await prisma.examRef.findUnique({
    where: { sourceExamId: input.examId },
  });
  if (!examRef) {
    throw new ResultServiceError('ExamRef not found in result_db for this examId', 404);
  }

  return prisma.$transaction(async (tx) => {
    const latest = await tx.answerKeyVersion.findFirst({
      where: { examId: input.examId },
      orderBy: [{ version: 'desc' }],
      select: { version: true },
    });

    const nextVersion = (latest?.version ?? 0) + 1;
    return tx.answerKeyVersion.create({
      data: {
        examId: input.examId,
        version: nextVersion,
        isFinal: input.isFinal,
        status: AnswerKeyStatus.DRAFT,
        questions: input.questions as unknown as Prisma.InputJsonValue,
        totalQuestions: input.questions.length,
        revisionNote: input.revisionNote ?? null,
      },
    });
  });
}

/**
 * Publishes an existing DRAFT answer key version atomically, marks older
 * published versions as SUPERSEDED (without deleting them), emits
 * AnswerKeyPublished.v1 via outbox, and enqueues scoring jobs.
 */
export async function publishAnswerKeyVersion(
  answerKeyVersionId: string,
  options: { queue?: ScoringQueueLike; triggerReason?: string } = {}
) {
  const target = await prisma.answerKeyVersion.findUnique({
    where: { id: answerKeyVersionId },
  });
  if (!target) {
    throw new ResultServiceError('Answer key version not found', 404);
  }
  if (target.status === AnswerKeyStatus.PUBLISHED) {
    return {
      alreadyPublished: true,
      answerKey: target,
      scoringEnqueue: { enqueued: 0, skippedExisting: 0, jobs: [] },
    };
  }
  if (target.status === AnswerKeyStatus.SUPERSEDED) {
    throw new ResultServiceError('Cannot publish an already superseded answer key version', 409);
  }

  const publishedAt = new Date();
  const event = createEventEnvelope({
    eventType: EVENT_TYPES.ANSWER_KEY_PUBLISHED,
    aggregateId: target.id,
    correlationId: target.id,
    occurredAt: publishedAt.toISOString(),
    payload: {
      answerKeyVersionId: target.id,
      examId: target.examId,
      version: target.version,
      isFinal: target.isFinal,
      totalQuestions: target.totalQuestions,
      publishedAt: publishedAt.toISOString(),
    },
  });

  const publishedKey = await prisma.$transaction(async (tx) => {
    await tx.answerKeyVersion.updateMany({
      where: {
        examId: target.examId,
        status: AnswerKeyStatus.PUBLISHED,
        id: { not: target.id },
      },
      data: { status: AnswerKeyStatus.SUPERSEDED },
    });

    const updated = await tx.answerKeyVersion.update({
      where: { id: target.id },
      data: {
        status: AnswerKeyStatus.PUBLISHED,
        publishedAt,
      },
    });

    await enqueueOutboxEvent(tx, {
      aggregateType: 'AnswerKeyVersion',
      event,
    });

    return updated;
  });

  let scoringEnqueue: {
    enqueued: number;
    skippedExisting: number;
    jobs: Array<{ id: string; bullmqJobId: string; applicationId: string }>;
  } = { enqueued: 0, skippedExisting: 0, jobs: [] };

  try {
    scoringEnqueue = await enqueueScoringJobsForExam({
      examId: publishedKey.examId,
      answerKeyVersionId: publishedKey.id,
      triggerReason: options.triggerReason ?? `ANSWER_KEY_V${publishedKey.version}_PUBLISHED`,
      queue: options.queue,
    });
  } catch (err) {
    console.warn(
      `[result-service] Deferred immediate scoring enqueue for key ${publishedKey.id} (AnswerKeyPublished outbox event will still trigger it):`,
      err
    );
  }

  return {
    alreadyPublished: false,
    answerKey: publishedKey,
    outboxEventId: event.eventId,
    scoringEnqueue,
  };
}

/**
 * Creates a brand-new immutable answer key version superseding an existing version,
 * optionally publishing it immediately and triggering rescoring of existing sheets.
 */
export async function reviseAnswerKeyVersion(
  sourceAnswerKeyId: string,
  input: ReviseAnswerKeyInput,
  options: { queue?: ScoringQueueLike } = {}
) {
  const source = await prisma.answerKeyVersion.findUnique({
    where: { id: sourceAnswerKeyId },
  });
  if (!source) {
    throw new ResultServiceError('Source answer key version not found', 404);
  }

  const nextKey = await prisma.$transaction(async (tx) => {
    const latest = await tx.answerKeyVersion.findFirst({
      where: { examId: source.examId },
      orderBy: [{ version: 'desc' }],
      select: { version: true },
    });

    const nextVersion = (latest?.version ?? 0) + 1;
    return tx.answerKeyVersion.create({
      data: {
        examId: source.examId,
        version: nextVersion,
        isFinal: input.isFinal ?? source.isFinal,
        status: AnswerKeyStatus.DRAFT,
        questions: input.questions as unknown as Prisma.InputJsonValue,
        totalQuestions: input.questions.length,
        revisionNote: input.revisionNote,
      },
    });
  });

  if (!input.triggerRescoring) {
    return {
      published: false,
      answerKey: nextKey,
      scoringEnqueue: { enqueued: 0, skippedExisting: 0, jobs: [] },
    };
  }

  const pubResult = await publishAnswerKeyVersion(nextKey.id, {
    queue: options.queue,
    triggerReason: `ANSWER_KEY_REVISED_V${nextKey.version}`,
  });

  return {
    published: true,
    answerKey: pubResult.answerKey,
    outboxEventId: pubResult.outboxEventId,
    scoringEnqueue: pubResult.scoringEnqueue,
  };
}

/**
 * Triggers exam-wide or application-subset rescoring against a published key version.
 */
export async function triggerExamRescoring(
  input: RescoreExamInput,
  options: { queue?: ScoringQueueLike } = {}
) {
  let targetKeyId = input.answerKeyVersionId;
  if (!targetKeyId) {
    const activePublished = await prisma.answerKeyVersion.findFirst({
      where: { examId: input.examId, status: AnswerKeyStatus.PUBLISHED },
      orderBy: [{ version: 'desc' }],
    });
    if (!activePublished) {
      throw new ResultServiceError('No PUBLISHED answer key version found for this exam', 404);
    }
    targetKeyId = activePublished.id;
  }

  return enqueueScoringJobsForExam({
    examId: input.examId,
    answerKeyVersionId: targetKeyId,
    triggerReason: input.reason,
    applicationIds: input.applicationIds,
    forceNewScoringRun: input.forceNewScoringRun,
    queue: options.queue,
  });
}

export async function listAnswerKeys(filters: { examId?: string; onlyPublished?: boolean }) {
  return prisma.answerKeyVersion.findMany({
    where: {
      ...(filters.examId ? { examId: filters.examId } : {}),
      ...(filters.onlyPublished
        ? { status: { in: [AnswerKeyStatus.PUBLISHED, AnswerKeyStatus.SUPERSEDED] } }
        : {}),
    },
    orderBy: [{ examId: 'asc' }, { version: 'desc' }],
  });
}

export async function getAnswerKeyById(id: string) {
  const key = await prisma.answerKeyVersion.findUnique({ where: { id } });
  if (!key) {
    throw new ResultServiceError('Answer key version not found', 404);
  }
  return key;
}
