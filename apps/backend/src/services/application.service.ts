import crypto from 'crypto';
import { ApplicationStatus, ExamStatus, PaymentStatus, Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { buildApplicationConfirmedEvent } from '../outbox/events';
import { enqueueOutboxEvent } from '../outbox/writer';

const SAFE_EXAM_SUMMARY_SELECT = {
  id: true,
  examCode: true,
  title: true,
  applicationStartDate: true,
  applicationEndDate: true,
  applicationFee: true,
  status: true,
} as const;

export const SAFE_APPLICATION_SELECT = {
  id: true,
  candidateId: true,
  examId: true,
  applicationNumber: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  exam: {
    select: SAFE_EXAM_SUMMARY_SELECT,
  },
} as const;

export type SafeApplication = Prisma.ExamApplicationGetPayload<{
  select: typeof SAFE_APPLICATION_SELECT;
}>;

export class ExamNotFoundError extends Error {
  public readonly statusCode = 404;

  constructor(message = 'Exam not found') {
    super(message);
    this.name = 'ExamNotFoundError';
  }
}

export class ExamNotOpenError extends Error {
  public readonly statusCode = 400;

  constructor(message = 'Exam is not open for applications') {
    super(message);
    this.name = 'ExamNotOpenError';
  }
}

export class DuplicateApplicationError extends Error {
  public readonly statusCode = 409;

  constructor(message = 'You have already applied for this exam') {
    super(message);
    this.name = 'DuplicateApplicationError';
  }
}

export class ApplicationNotFoundError extends Error {
  public readonly statusCode = 404;

  constructor(message = 'Application not found') {
    super(message);
    this.name = 'ApplicationNotFoundError';
  }
}

export class ApplicationForbiddenError extends Error {
  public readonly statusCode = 403;

  constructor(message = 'You do not have permission to view this application') {
    super(message);
    this.name = 'ApplicationForbiddenError';
  }
}

export class ApplicationSyncPreconditionError extends Error {
  public readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = 'ApplicationSyncPreconditionError';
  }
}

function generateApplicationNumber(): string {
  const year = new Date().getUTCFullYear();
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `APP-${year}-${suffix}`;
}

function isApplicationNumberConflict(error: Prisma.PrismaClientKnownRequestError): boolean {
  const target = error.meta?.target;
  if (Array.isArray(target)) {
    return target.includes('application_number') || target.includes('applicationNumber');
  }
  if (typeof target === 'string') {
    return target.includes('application_number') || target.includes('applicationNumber');
  }
  return false;
}

/**
 * Creates a DRAFT exam application for the authenticated candidate after verifying
 * the exam exists, is OPEN, has an active application window, and has not already
 * been applied to by this candidate.
 */
export async function applyForExam(
  candidateId: string,
  examId: string,
  now = new Date()
): Promise<SafeApplication> {
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    select: {
      id: true,
      status: true,
      applicationStartDate: true,
      applicationEndDate: true,
    },
  });

  if (!exam) {
    throw new ExamNotFoundError();
  }

  if (exam.status !== ExamStatus.OPEN) {
    throw new ExamNotOpenError('This exam is not open for applications');
  }

  if (now < exam.applicationStartDate) {
    throw new ExamNotOpenError('Application window for this exam has not started yet');
  }

  if (now >= exam.applicationEndDate) {
    throw new ExamNotOpenError('Application window for this exam has closed');
  }

  const existing = await prisma.examApplication.findUnique({
    where: {
      candidateId_examId: { candidateId, examId },
    },
    select: { id: true },
  });

  if (existing) {
    throw new DuplicateApplicationError();
  }

  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await prisma.examApplication.create({
        data: {
          candidateId,
          examId,
          applicationNumber: generateApplicationNumber(),
          status: ApplicationStatus.DRAFT,
        },
        select: SAFE_APPLICATION_SELECT,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        if (isApplicationNumberConflict(error) && attempt < maxAttempts) {
          continue;
        }
        throw new DuplicateApplicationError();
      }
      throw error;
    }
  }

  throw new DuplicateApplicationError();
}

/**
 * Lists all applications belonging to the authenticated candidate.
 */
export async function listCandidateApplications(candidateId: string): Promise<SafeApplication[]> {
  return prisma.examApplication.findMany({
    where: { candidateId },
    orderBy: { createdAt: 'desc' },
    select: SAFE_APPLICATION_SELECT,
  });
}

/**
 * Fetches a single application only if it belongs to the authenticated candidate.
 */
export async function getCandidateApplicationById(
  candidateId: string,
  applicationId: string
): Promise<SafeApplication> {
  const application = await prisma.examApplication.findUnique({
    where: { id: applicationId },
    select: SAFE_APPLICATION_SELECT,
  });

  if (!application) {
    throw new ApplicationNotFoundError();
  }

  if (application.candidateId !== candidateId) {
    throw new ApplicationForbiddenError();
  }

  return application;
}

export interface SyncApplicationResult {
  application: SafeApplication;
  paymentId: string;
  outboxEventId: string;
}

/**
 * Emits an ApplicationConfirmed.v1 transactional outbox event for an already-CONFIRMED
 * application with a verified SUCCESS payment without modifying application or payment state.
 */
export async function syncConfirmedApplication(
  applicationId: string,
  expected?: { candidateId?: string; examId?: string }
): Promise<SyncApplicationResult> {
  return prisma.$transaction(async (tx) => {
    const application = await tx.examApplication.findUnique({
      where: { id: applicationId },
      select: {
        ...SAFE_APPLICATION_SELECT,
        candidate: {
          select: {
            fullName: true,
            dateOfBirth: true,
            email: true,
            phone: true,
          },
        },
        payments: {
          where: { status: PaymentStatus.SUCCESS },
          orderBy: { updatedAt: 'desc' },
          take: 1,
          select: {
            id: true,
            gatewayTransactionId: true,
            updatedAt: true,
          },
        },
      },
    });

    if (!application) {
      throw new ApplicationNotFoundError();
    }

    if (expected?.candidateId && application.candidateId !== expected.candidateId) {
      throw new ApplicationSyncPreconditionError(
        'Supplied candidateId does not match the application record'
      );
    }

    if (expected?.examId && application.examId !== expected.examId) {
      throw new ApplicationSyncPreconditionError(
        'Supplied examId does not match the application record'
      );
    }

    if (application.status !== ApplicationStatus.CONFIRMED) {
      throw new ApplicationSyncPreconditionError(
        `Application must be CONFIRMED before synchronization (current status: ${application.status})`
      );
    }

    const successfulPayment = application.payments[0];
    if (!successfulPayment) {
      throw new ApplicationSyncPreconditionError(
        'Application does not have a successful payment record'
      );
    }

    const confirmedEvent = buildApplicationConfirmedEvent({
      applicationId: application.id,
      applicationNumber: application.applicationNumber,
      candidateId: application.candidateId,
      examId: application.examId,
      paymentId: successfulPayment.id,
      gatewayTransactionId: successfulPayment.gatewayTransactionId ?? null,
      candidate: application.candidate,
      confirmedAt: successfulPayment.updatedAt ?? application.updatedAt,
    });

    await enqueueOutboxEvent(tx, {
      aggregateType: 'ExamApplication',
      event: confirmedEvent,
    });

    const { candidate: _candidate, payments: _payments, ...safeApplication } = application;

    return {
      application: safeApplication,
      paymentId: successfulPayment.id,
      outboxEventId: confirmedEvent.eventId,
    };
  });
}
