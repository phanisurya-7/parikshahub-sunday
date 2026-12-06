import crypto from 'crypto';
import { ApplicationStatus, ExamStatus, PaymentStatus, Prisma } from '@prisma/client';
import { createEventEnvelope, EVENT_TYPES } from '../config/contracts';
import { getPaymentWebhookSecret } from '../config/env';
import { prisma } from '../config/prisma';
import { enqueueOutboxEvent } from '../outbox/writer';
import {
  ApplicationForbiddenError,
  ApplicationNotFoundError,
} from './application.service';
import { SimulateCallbackInput } from '../validators/payment.validator';

export const SAFE_PAYMENT_SELECT = {
  id: true,
  applicationId: true,
  amount: true,
  status: true,
  gatewayTransactionId: true,
  idempotencyKey: true,
  statusNote: true,
  createdAt: true,
  updatedAt: true,
  application: {
    select: {
      id: true,
      candidateId: true,
      examId: true,
      applicationNumber: true,
      status: true,
      exam: {
        select: {
          id: true,
          examCode: true,
          title: true,
          applicationFee: true,
        },
      },
    },
  },
  transitions: {
    orderBy: { createdAt: 'asc' as const },
    select: {
      id: true,
      fromStatus: true,
      toStatus: true,
      eventType: true,
      gatewayTransactionId: true,
      note: true,
      createdAt: true,
    },
  },
} as const;

export type SafePayment = Prisma.PaymentGetPayload<{ select: typeof SAFE_PAYMENT_SELECT }>;

export class PaymentNotFoundError extends Error {
  public readonly statusCode = 404;

  constructor(message = 'Payment not found') {
    super(message);
    this.name = 'PaymentNotFoundError';
  }
}

export class PaymentForbiddenError extends Error {
  public readonly statusCode = 403;

  constructor(message = 'You do not have permission to access this payment') {
    super(message);
    this.name = 'PaymentForbiddenError';
  }
}

export class DuplicatePaymentError extends Error {
  public readonly statusCode = 409;

  constructor(message = 'Payment conflict for this application') {
    super(message);
    this.name = 'DuplicatePaymentError';
  }
}

export class ApplicationNotPayableError extends Error {
  public readonly statusCode = 400;

  constructor(message = 'This application is not eligible for payment') {
    super(message);
    this.name = 'ApplicationNotPayableError';
  }
}

export class MissingSignatureError extends Error {
  public readonly statusCode = 401;

  constructor(message = 'Missing payment gateway signature') {
    super(message);
    this.name = 'MissingSignatureError';
  }
}

export class InvalidSignatureError extends Error {
  public readonly statusCode = 403;

  constructor(message = 'Invalid payment gateway signature') {
    super(message);
    this.name = 'InvalidSignatureError';
  }
}

export class WebhookNotConfiguredError extends Error {
  public readonly statusCode = 503;

  constructor(message = 'Payment webhook verification secret is not configured') {
    super(message);
    this.name = 'WebhookNotConfiguredError';
  }
}

/**
 * Generates an HMAC-SHA256 signature for simulated payment gateway callbacks.
 */
export function signCallbackPayload(payload: {
  paymentId: string;
  gatewayTransactionId?: string;
  outcome: 'SUCCESS' | 'FAILED' | 'TIMEOUT';
}): string {
  const secret = getPaymentWebhookSecret();
  if (!secret) {
    throw new WebhookNotConfiguredError();
  }

  const canonical = `${payload.paymentId}:${payload.gatewayTransactionId ?? ''}:${payload.outcome}`;
  return crypto.createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

/**
 * Verifies the simulated gateway HMAC signature using timing-safe comparison.
 */
export function verifyCallbackSignature(
  payload: SimulateCallbackInput,
  signatureHeader: string | undefined
): void {
  const secret = getPaymentWebhookSecret();
  if (!secret) {
    throw new WebhookNotConfiguredError();
  }

  const provided = signatureHeader?.trim();
  if (!provided) {
    throw new MissingSignatureError();
  }

  const expected = signCallbackPayload(payload);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');

  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    throw new InvalidSignatureError();
  }
}

/**
 * Initiates a local simulated payment for the authenticated candidate's application.
 * Fee is always read from the Exam record in PostgreSQL, never from the client.
 */
export async function initiatePayment(
  candidateId: string,
  applicationId: string,
  clientIdempotencyKey?: string,
  now = new Date()
): Promise<{ created: boolean; payment: SafePayment }> {
  try {
    return await prisma.$transaction(async (tx) => {
      // Lock the parent application row to serialize concurrent payment initiations
      await tx.$queryRaw`SELECT id FROM "exam_applications" WHERE id = ${applicationId}::uuid FOR UPDATE`;

      const application = await tx.examApplication.findUnique({
        where: { id: applicationId },
        include: {
          exam: {
            select: {
              applicationFee: true,
              status: true,
              applicationEndDate: true,
            },
          },
        },
      });

      if (!application) {
        throw new ApplicationNotFoundError();
      }

      if (application.candidateId !== candidateId) {
        throw new ApplicationForbiddenError('You can only initiate payment for your own application');
      }

      if (clientIdempotencyKey) {
        const existingByKey = await tx.payment.findUnique({
          where: { idempotencyKey: clientIdempotencyKey },
          select: SAFE_PAYMENT_SELECT,
        });

        if (existingByKey) {
          if (existingByKey.applicationId !== applicationId) {
            throw new DuplicatePaymentError('Idempotency key already used for another application');
          }
          return { created: false, payment: existingByKey };
        }
      }

      if (application.status === ApplicationStatus.CONFIRMED) {
        throw new DuplicatePaymentError('Payment has already been completed for this application');
      }

      if (
        application.status === ApplicationStatus.CANCELLED ||
        application.status === ApplicationStatus.REJECTED
      ) {
        throw new ApplicationNotPayableError();
      }

      if (
        application.exam.status !== ExamStatus.OPEN ||
        now >= application.exam.applicationEndDate
      ) {
        throw new ApplicationNotPayableError(
          'Examination is no longer open for fee payment'
        );
      }

      const activeOrSuccessfulPayment = await tx.payment.findFirst({
        where: {
          applicationId,
          status: {
            in: [PaymentStatus.PENDING, PaymentStatus.PROCESSING, PaymentStatus.SUCCESS],
          },
        },
        select: { id: true, status: true },
      });

      if (activeOrSuccessfulPayment) {
        if (activeOrSuccessfulPayment.status === PaymentStatus.SUCCESS) {
          throw new DuplicatePaymentError('Payment has already been completed for this application');
        }
        throw new DuplicatePaymentError(
          'A payment attempt is already in progress for this application'
        );
      }

      const idempotencyKey = clientIdempotencyKey ?? `pay_${crypto.randomUUID()}`;
      const initNote = 'Payment initiated; awaiting gateway callback';

      const payment = await tx.payment.create({
        data: {
          applicationId,
          amount: application.exam.applicationFee,
          status: PaymentStatus.PENDING,
          idempotencyKey,
          statusNote: initNote,
          transitions: {
            create: {
              fromStatus: null,
              toStatus: PaymentStatus.PENDING,
              eventType: 'PAYMENT_INITIATED',
              note: initNote,
            },
          },
        },
        select: SAFE_PAYMENT_SELECT,
      });

      if (
        application.status === ApplicationStatus.DRAFT ||
        application.status === ApplicationStatus.SUBMITTED
      ) {
        await tx.examApplication.update({
          where: { id: applicationId },
          data: { status: ApplicationStatus.PAYMENT_PENDING },
        });
        payment.application.status = ApplicationStatus.PAYMENT_PENDING;
      }

      return { created: true, payment };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new DuplicatePaymentError('Duplicate payment request detected');
    }
    throw error;
  }
}

/**
 * Lists all payment attempts belonging to the authenticated candidate.
 */
export async function listCandidatePayments(candidateId: string): Promise<SafePayment[]> {
  return prisma.payment.findMany({
    where: {
      application: {
        candidateId,
      },
    },
    orderBy: { createdAt: 'desc' },
    select: SAFE_PAYMENT_SELECT,
  });
}

/**
 * Retrieves payment details only if the payment belongs to the authenticated candidate.
 */
export async function getCandidatePaymentById(
  candidateId: string,
  paymentId: string
): Promise<SafePayment> {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: SAFE_PAYMENT_SELECT,
  });

  if (!payment) {
    throw new PaymentNotFoundError();
  }

  if (payment.application.candidateId !== candidateId) {
    throw new PaymentForbiddenError();
  }

  return payment;
}

export interface CallbackResult {
  idempotent: boolean;
  ignored: boolean;
  message: string;
  payment: SafePayment;
}

/**
 * Processes a verified simulated gateway callback inside an atomic transaction.
 * Locks the parent ExamApplication row to prevent concurrent duplicate successes.
 */
export async function processSimulatedCallback(
  input: SimulateCallbackInput
): Promise<CallbackResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const initialLookup = await tx.payment.findUnique({
        where: { id: input.paymentId },
        select: { id: true, applicationId: true },
      });

      if (!initialLookup) {
        throw new PaymentNotFoundError();
      }

      // Row-level lock serializes all concurrent callbacks for this application
      await tx.$queryRaw`SELECT id FROM "exam_applications" WHERE id = ${initialLookup.applicationId}::uuid FOR UPDATE`;

      const payment = await tx.payment.findUnique({
        where: { id: input.paymentId },
        select: SAFE_PAYMENT_SELECT,
      });

      if (!payment) {
        throw new PaymentNotFoundError();
      }

      // Already succeeded: idempotent for duplicate SUCCESS, and ignore late FAILED/TIMEOUT
      if (payment.status === PaymentStatus.SUCCESS) {
        if (input.outcome === 'SUCCESS') {
          if (
            input.gatewayTransactionId &&
            payment.gatewayTransactionId &&
            input.gatewayTransactionId !== payment.gatewayTransactionId
          ) {
            throw new DuplicatePaymentError(
              'Payment already confirmed with a different gateway transaction ID'
            );
          }
          return {
            idempotent: true,
            ignored: false,
            message: 'Payment already confirmed',
            payment,
          };
        }

        return {
          idempotent: true,
          ignored: true,
          message: 'Payment already succeeded; late callback ignored',
          payment,
        };
      }

      // Already terminally failed: idempotent for FAILED/TIMEOUT; block confirming a failed payment
      if (payment.status === PaymentStatus.FAILED) {
        if (input.outcome === 'SUCCESS') {
          throw new DuplicatePaymentError(
            'Cannot confirm an already failed payment; initiate a new payment attempt'
          );
        }

        return {
          idempotent: true,
          ignored: input.outcome !== 'FAILED',
          message:
            input.outcome === 'FAILED'
              ? 'Payment already marked failed'
              : 'Payment already failed; late timeout callback ignored',
          payment,
        };
      }

      // Payment is currently PENDING or PROCESSING (including after an earlier TIMEOUT)
      if (input.outcome === 'SUCCESS') {
        const existingSuccess = await tx.payment.findFirst({
          where: {
            applicationId: payment.applicationId,
            status: PaymentStatus.SUCCESS,
            id: { not: payment.id },
          },
          select: { id: true },
        });

        if (existingSuccess) {
          throw new DuplicatePaymentError(
            'Application already has a confirmed successful payment'
          );
        }

        const successNote = 'Payment confirmed by simulated gateway';
        const updatedPayment = await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: PaymentStatus.SUCCESS,
            gatewayTransactionId: input.gatewayTransactionId,
            statusNote: successNote,
            transitions: {
              create: {
                fromStatus: payment.status,
                toStatus: PaymentStatus.SUCCESS,
                eventType: 'CALLBACK_SUCCESS',
                gatewayTransactionId: input.gatewayTransactionId,
                note: successNote,
              },
            },
          },
          select: SAFE_PAYMENT_SELECT,
        });

        const updatedApplication = await tx.examApplication.update({
          where: { id: payment.applicationId },
          data: { status: ApplicationStatus.CONFIRMED },
          select: {
            id: true,
            applicationNumber: true,
            candidateId: true,
            examId: true,
            candidate: {
              select: {
                fullName: true,
                dateOfBirth: true,
                email: true,
                phone: true,
              },
            },
          },
        });
        updatedPayment.application.status = ApplicationStatus.CONFIRMED;

        const candidateWithContact = updatedApplication.candidate as {
          fullName: string;
          dateOfBirth: Date;
          email?: string;
          phone?: string;
        };

        const confirmedEvent = createEventEnvelope({
          eventType: EVENT_TYPES.APPLICATION_CONFIRMED,
          aggregateId: updatedApplication.id,
          payload: {
            applicationId: updatedApplication.id,
            applicationNumber: updatedApplication.applicationNumber,
            candidateId: updatedApplication.candidateId,
            examId: updatedApplication.examId,
            paymentId: updatedPayment.id,
            gatewayTransactionId: updatedPayment.gatewayTransactionId ?? null,
            candidateSnapshot: {
              fullName: candidateWithContact.fullName,
              dateOfBirth: candidateWithContact.dateOfBirth.toISOString().slice(0, 10),
              ...(candidateWithContact.email ? { email: candidateWithContact.email } : {}),
              ...(candidateWithContact.phone ? { phone: candidateWithContact.phone } : {}),
            },
            confirmedAt: updatedPayment.updatedAt.toISOString(),
          },
        });

        await enqueueOutboxEvent(tx, {
          aggregateType: 'ExamApplication',
          event: confirmedEvent,
        });

        return {
          idempotent: false,
          ignored: false,
          message: 'Payment confirmed and application marked CONFIRMED',
          payment: updatedPayment,
        };
      }

      if (input.outcome === 'TIMEOUT') {
        const timeoutNote = 'Gateway timeout — outcome uncertain; awaiting final confirmation';
        const alreadyProcessing = payment.status === PaymentStatus.PROCESSING;

        if (alreadyProcessing) {
          return {
            idempotent: true,
            ignored: false,
            message: 'Gateway timed out; payment remains in uncertain PROCESSING state',
            payment,
          };
        }

        const updatedPayment = await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: PaymentStatus.PROCESSING,
            ...(input.gatewayTransactionId ? { gatewayTransactionId: input.gatewayTransactionId } : {}),
            statusNote: timeoutNote,
            transitions: {
              create: {
                fromStatus: payment.status,
                toStatus: PaymentStatus.PROCESSING,
                eventType: 'CALLBACK_TIMEOUT',
                gatewayTransactionId: input.gatewayTransactionId ?? null,
                note: timeoutNote,
              },
            },
          },
          select: SAFE_PAYMENT_SELECT,
        });

        return {
          idempotent: false,
          ignored: false,
          message: 'Gateway timed out; payment remains in uncertain PROCESSING state',
          payment: updatedPayment,
        };
      }

      // outcome === 'FAILED'
      const failNote = 'Payment failed at simulated gateway';
      const updatedPayment = await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.FAILED,
          ...(input.gatewayTransactionId ? { gatewayTransactionId: input.gatewayTransactionId } : {}),
          statusNote: failNote,
          transitions: {
            create: {
              fromStatus: payment.status,
              toStatus: PaymentStatus.FAILED,
              eventType: 'CALLBACK_FAILED',
              gatewayTransactionId: input.gatewayTransactionId ?? null,
              note: failNote,
            },
          },
        },
        select: SAFE_PAYMENT_SELECT,
      });

      if (payment.application.status === ApplicationStatus.PAYMENT_PENDING) {
        await tx.examApplication.update({
          where: { id: payment.applicationId },
          data: { status: ApplicationStatus.DRAFT },
        });
        updatedPayment.application.status = ApplicationStatus.DRAFT;
      }

      return {
        idempotent: false,
        ignored: false,
        message: 'Payment marked FAILED',
        payment: updatedPayment,
      };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new DuplicatePaymentError(
        'Duplicate successful payment or gateway transaction ID detected'
      );
    }
    throw error;
  }
}
