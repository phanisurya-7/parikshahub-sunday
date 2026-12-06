import { ExamStatus, Prisma } from '@prisma/client';
import { createEventEnvelope, EVENT_TYPES } from '../config/contracts';
import { prisma } from '../config/prisma';
import { enqueueOutboxEvent } from '../outbox/writer';
import { CreateExamInput } from '../validators/exam.validator';

export const SAFE_EXAM_SELECT = {
  id: true,
  examCode: true,
  title: true,
  description: true,
  applicationStartDate: true,
  applicationEndDate: true,
  applicationFee: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type SafeExam = Prisma.ExamGetPayload<{ select: typeof SAFE_EXAM_SELECT }>;

export class DuplicateExamCodeError extends Error {
  public readonly statusCode = 409;

  constructor(message = 'An exam with this examCode already exists') {
    super(message);
    this.name = 'DuplicateExamCodeError';
  }
}

export class ExamNotFoundError extends Error {
  public readonly statusCode = 404;

  constructor(message = 'Exam not found') {
    super(message);
    this.name = 'ExamNotFoundError';
  }
}

function buildExamCatalogUpsertedEvent(exam: SafeExam) {
  return createEventEnvelope({
    eventType: EVENT_TYPES.EXAM_CATALOG_UPSERTED,
    aggregateId: exam.id,
    payload: {
      examId: exam.id,
      examCode: exam.examCode,
      title: exam.title,
      status: exam.status,
      applicationStartDate: exam.applicationStartDate.toISOString(),
      applicationEndDate: exam.applicationEndDate.toISOString(),
      applicationFee: exam.applicationFee.toString(),
    },
  });
}

/**
 * Lists only OPEN examinations whose application window is currently active.
 */
export async function listOpenExams(now = new Date()): Promise<SafeExam[]> {
  return prisma.exam.findMany({
    where: {
      status: ExamStatus.OPEN,
      applicationStartDate: { lte: now },
      applicationEndDate: { gt: now },
    },
    orderBy: { applicationStartDate: 'asc' },
    select: SAFE_EXAM_SELECT,
  });
}

/**
 * Retrieves safe public details for a single examination by ID.
 */
export async function getExamById(examId: string): Promise<SafeExam | null> {
  return prisma.exam.findUnique({
    where: { id: examId },
    select: SAFE_EXAM_SELECT,
  });
}

/**
 * Creates a new examination (admin-only).
 */
export async function createExam(input: CreateExamInput): Promise<SafeExam> {
  try {
    return await prisma.$transaction(async (tx) => {
      const exam = await tx.exam.create({
        data: {
          examCode: input.examCode,
          title: input.title,
          description: input.description ?? null,
          applicationStartDate: input.applicationStartDate,
          applicationEndDate: input.applicationEndDate,
          applicationFee: new Prisma.Decimal(input.applicationFee.toFixed(2)),
          status: input.status ?? ExamStatus.DRAFT,
        },
        select: SAFE_EXAM_SELECT,
      });

      const examEvent = buildExamCatalogUpsertedEvent(exam);

      await enqueueOutboxEvent(tx, {
        aggregateType: 'Exam',
        event: examEvent,
      });

      return exam;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new DuplicateExamCodeError();
    }
    throw error;
  }
}

export interface SyncExamCatalogResult {
  exam: SafeExam;
  outboxEventId: string;
}

/**
 * Emits an ExamCatalogUpserted.v1 transactional outbox event for an already-existing
 * examination without creating or modifying the exam row.
 */
export async function syncExamCatalog(examId: string): Promise<SyncExamCatalogResult> {
  return prisma.$transaction(async (tx) => {
    const exam = await tx.exam.findUnique({
      where: { id: examId },
      select: SAFE_EXAM_SELECT,
    });

    if (!exam) {
      throw new ExamNotFoundError();
    }

    const examEvent = buildExamCatalogUpsertedEvent(exam);

    await enqueueOutboxEvent(tx, {
      aggregateType: 'Exam',
      event: examEvent,
    });

    return {
      exam,
      outboxEventId: examEvent.eventId,
    };
  });
}
