import crypto from 'crypto';
import { z } from 'zod';
import {
  AnswerKeyStatus,
  ObjectionPaymentStatus,
  ObjectionStatus,
} from '../../generated/prisma';
import {
  defaultResultStorage,
  MINIO_BUCKET,
  ResultObjectStorageAdapter,
} from '../config/minio';
import { prisma } from '../config/prisma';
import {
  AnswerKeyQuestionConfig,
  createObjectionSchema,
  payObjectionSchema,
  reviewObjectionSchema,
} from '../validators/result.validator';
import { ResultServiceError } from './scoring.service';

export type CreateObjectionInput = z.infer<typeof createObjectionSchema>;
export type PayObjectionInput = z.infer<typeof payObjectionSchema>;
export type ReviewObjectionInput = z.infer<typeof reviewObjectionSchema>;

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

/**
 * Candidate submits an answer-key objection after ownership & published-key verification,
 * with optional Silo supporting attachment and initial audit trail.
 */
export async function submitObjection(
  candidateId: string,
  input: CreateObjectionInput,
  storage: ResultObjectStorageAdapter = defaultResultStorage
) {
  const appRef = await prisma.confirmedApplicationRef.findUnique({
    where: { applicationId: input.applicationId },
  });
  if (!appRef || appRef.examId !== input.examId) {
    throw new ResultServiceError(
      'Confirmed application reference not found for this exam',
      404
    );
  }
  if (appRef.candidateId !== candidateId) {
    throw new ResultServiceError(
      'Forbidden: you can only raise objections for your own confirmed application',
      403
    );
  }

  const keyVersion = await prisma.answerKeyVersion.findUnique({
    where: { id: input.answerKeyVersionId },
  });
  if (!keyVersion || keyVersion.examId !== input.examId) {
    throw new ResultServiceError('Answer key version not found for this exam', 404);
  }
  if (
    keyVersion.status !== AnswerKeyStatus.PUBLISHED &&
    keyVersion.status !== AnswerKeyStatus.SUPERSEDED
  ) {
    throw new ResultServiceError(
      'Objections can only be submitted against a published answer key version',
      409
    );
  }

  const questions = keyVersion.questions as unknown as AnswerKeyQuestionConfig[];
  const matchingQuestion = questions.find((q) => q.questionId === input.questionId);
  if (!matchingQuestion) {
    throw new ResultServiceError(
      `Question "${input.questionId}" does not exist in answer key v${keyVersion.version}`,
      400
    );
  }

  let attachmentS3Key: string | null = null;
  if (input.attachmentBase64) {
    const attachmentBuf = Buffer.from(input.attachmentBase64, 'base64');
    if (attachmentBuf.length === 0) {
      throw new ResultServiceError('attachmentBase64 decoded to empty buffer', 400);
    }
    const ext =
      input.attachmentMimeType === 'application/pdf'
        ? 'pdf'
        : input.attachmentMimeType === 'image/png'
          ? 'png'
          : input.attachmentMimeType === 'image/jpeg'
            ? 'jpg'
            : 'txt';
    attachmentS3Key = `objections/${input.examId}/${input.applicationId}/${input.questionId}/${crypto.randomUUID()}.${ext}`;
    await storage.putObjectBuffer(
      MINIO_BUCKET,
      attachmentS3Key,
      attachmentBuf,
      input.attachmentMimeType ?? 'application/octet-stream',
      {
        examId: input.examId,
        applicationId: input.applicationId,
        questionId: input.questionId,
      }
    );
  }

  const initialStatus =
    input.feeAmountInPaise === 0 ? ObjectionStatus.UNDER_REVIEW : ObjectionStatus.SUBMITTED;

  try {
    return await prisma.$transaction(async (tx) => {
      const objection = await tx.objection.create({
        data: {
          examId: input.examId,
          applicationId: input.applicationId,
          candidateId,
          answerKeyVersionId: input.answerKeyVersionId,
          questionId: input.questionId,
          claimedAnswer: input.claimedAnswer,
          rationale: input.rationale,
          attachmentS3Key,
          feeAmountInPaise: input.feeAmountInPaise,
          status: initialStatus,
        },
      });

      await tx.objectionAuditLog.create({
        data: {
          objectionId: objection.id,
          actorType: 'CANDIDATE',
          actorId: candidateId,
          fromStatus: null,
          toStatus: initialStatus,
          action: 'OBJECTION_SUBMITTED',
          note: `Objection raised on ${input.questionId} claiming "${input.claimedAnswer}"`,
        },
      });

      return objection;
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new ResultServiceError(
        'An objection for this question and answer-key version already exists for this application',
        409
      );
    }
    throw err;
  }
}

/**
 * Pays the objection fee idempotently and atomically transitions SUBMITTED -> PAID.
 */
export async function payObjectionFee(
  candidateId: string,
  objectionId: string,
  input: PayObjectionInput
) {
  const idempotencyKey =
    input.idempotencyKey ?? `objpay__${objectionId}__${candidateId}__default`;

  const existingByKey = await prisma.objectionPayment.findUnique({
    where: { idempotencyKey },
  });
  if (existingByKey) {
    const objection = await prisma.objection.findUnique({ where: { id: objectionId } });
    return {
      idempotent: true,
      objection,
      payment: existingByKey,
    };
  }

  const objection = await prisma.objection.findUnique({ where: { id: objectionId } });
  if (!objection) {
    throw new ResultServiceError('Objection not found', 404);
  }
  if (objection.candidateId !== candidateId) {
    throw new ResultServiceError('Forbidden: you do not own this objection', 403);
  }
  if (objection.feeAmountInPaise === 0) {
    throw new ResultServiceError('This objection does not require a fee payment', 409);
  }
  if (
    objection.status === ObjectionStatus.ACCEPTED ||
    objection.status === ObjectionStatus.REJECTED
  ) {
    throw new ResultServiceError('Cannot pay for an already resolved objection', 409);
  }
  if (objection.status === ObjectionStatus.PAID || objection.status === ObjectionStatus.UNDER_REVIEW) {
    const paidPayment = await prisma.objectionPayment.findFirst({
      where: { objectionId: objection.id, status: ObjectionPaymentStatus.PAID },
    });
    if (paidPayment) {
      return { idempotent: true, objection, payment: paidPayment };
    }
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const payment = await tx.objectionPayment.create({
        data: {
          objectionId: objection.id,
          candidateId,
          idempotencyKey,
          amountInPaise: objection.feeAmountInPaise,
          status: ObjectionPaymentStatus.PAID,
          providerRef: `SIM_OBJ_${crypto.randomUUID().slice(0, 12).toUpperCase()}`,
        },
      });

      const updatedObjection = await tx.objection.update({
        where: { id: objection.id },
        data: { status: ObjectionStatus.PAID },
      });

      await tx.objectionAuditLog.create({
        data: {
          objectionId: objection.id,
          actorType: 'CANDIDATE',
          actorId: candidateId,
          fromStatus: objection.status,
          toStatus: ObjectionStatus.PAID,
          action: 'OBJECTION_FEE_PAID',
          note: `Paid ${objection.feeAmountInPaise} paise (paymentId=${payment.id})`,
        },
      });

      return { idempotent: false, objection: updatedObjection, payment };
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const winnerByKey = await prisma.objectionPayment.findUnique({
        where: { idempotencyKey },
      });
      if (winnerByKey) {
        const latestObj = await prisma.objection.findUnique({ where: { id: objection.id } });
        return { idempotent: true, objection: latestObj, payment: winnerByKey };
      }
      throw new ResultServiceError('Objection fee has already been paid', 409);
    }
    throw err;
  }
}

/**
 * Admin reviews an objection and, upon ACCEPTED resolution of a paid objection,
 * guarantees at-most-once refund execution via an atomic conditional SQL update
 * inside the resolution transaction (preventing duplicate refunds under concurrency).
 */
export async function reviewObjection(
  adminActorId: string,
  objectionId: string,
  input: ReviewObjectionInput
) {
  const existing = await prisma.objection.findUnique({ where: { id: objectionId } });
  if (!existing) {
    throw new ResultServiceError('Objection not found', 404);
  }

  if (input.decision === 'UNDER_REVIEW') {
    if (
      existing.status !== ObjectionStatus.SUBMITTED &&
      existing.status !== ObjectionStatus.PAID
    ) {
      throw new ResultServiceError(
        `Cannot transition objection from ${existing.status} to UNDER_REVIEW`,
        409
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.objection.update({
        where: { id: objectionId },
        data: { status: ObjectionStatus.UNDER_REVIEW },
      });
      await tx.objectionAuditLog.create({
        data: {
          objectionId,
          actorType: 'ADMIN',
          actorId: adminActorId,
          fromStatus: existing.status,
          toStatus: ObjectionStatus.UNDER_REVIEW,
          action: 'MARKED_UNDER_REVIEW',
          note: input.resolutionNote,
        },
      });
      return row;
    });

    return {
      objection: updated,
      refundIssued: false,
      refundedPaymentId: null as string | null,
    };
  }

  const targetStatus =
    input.decision === 'ACCEPTED' ? ObjectionStatus.ACCEPTED : ObjectionStatus.REJECTED;
  const refundKey = input.refundIdempotencyKey ?? `refund__${objectionId}__${crypto.randomUUID()}`;

  return prisma.$transaction(async (tx) => {
    // Atomic conditional status lock: ONLY one concurrent reviewer can transition an unresolved objection
    const claimedObjections = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      UPDATE "objections"
      SET status = ${targetStatus}::"ObjectionStatus",
          reviewed_by = ${adminActorId},
          resolution_note = ${input.resolutionNote},
          resolved_at = NOW(),
          updated_at = NOW()
      WHERE id = ${objectionId}::uuid
        AND status IN ('SUBMITTED'::"ObjectionStatus", 'PAID'::"ObjectionStatus", 'UNDER_REVIEW'::"ObjectionStatus")
      RETURNING id, status::text AS status
    `;

    if (claimedObjections.length === 0) {
      throw new ResultServiceError('Objection has already been resolved', 409);
    }

    await tx.objectionAuditLog.create({
      data: {
        objectionId,
        actorType: 'ADMIN',
        actorId: adminActorId,
        fromStatus: existing.status,
        toStatus: targetStatus,
        action: targetStatus === ObjectionStatus.ACCEPTED ? 'OBJECTION_ACCEPTED' : 'OBJECTION_REJECTED',
        note: input.resolutionNote,
      },
    });

    let refundedPaymentId: string | null = null;

    if (targetStatus === ObjectionStatus.ACCEPTED && input.refundOnAccept) {
      // Atomic conditional refund: only transitions a payment currently in PAID -> REFUNDED once
      const refundedRows = await tx.$queryRaw<Array<{ id: string; amount_in_paise: number }>>`
        UPDATE "objection_payments"
        SET status = 'REFUNDED'::"ObjectionPaymentStatus",
            refund_idempotency_key = ${refundKey},
            refunded_at = NOW(),
            updated_at = NOW()
        WHERE objection_id = ${objectionId}::uuid
          AND status = 'PAID'::"ObjectionPaymentStatus"
        RETURNING id, amount_in_paise
      `;

      if (refundedRows.length > 0) {
        refundedPaymentId = refundedRows[0].id;
        await tx.objectionAuditLog.create({
          data: {
            objectionId,
            actorType: 'SYSTEM',
            actorId: adminActorId,
            fromStatus: ObjectionPaymentStatus.PAID,
            toStatus: ObjectionPaymentStatus.REFUNDED,
            action: 'FEE_REFUNDED',
            note: `Refunded ${refundedRows[0].amount_in_paise} paise once (paymentId=${refundedPaymentId})`,
          },
        });
      }
    }

    const updatedObjection = await tx.objection.findUnique({
      where: { id: objectionId },
      include: {
        payments: true,
        auditLogs: { orderBy: [{ createdAt: 'asc' }] },
      },
    });

    return {
      objection: updatedObjection,
      refundIssued: refundedPaymentId !== null,
      refundedPaymentId,
    };
  });
}

export async function listCandidateObjections(candidateId: string, examId?: string) {
  return prisma.objection.findMany({
    where: {
      candidateId,
      ...(examId ? { examId } : {}),
    },
    include: {
      payments: true,
      auditLogs: { orderBy: [{ createdAt: 'asc' }] },
    },
    orderBy: [{ createdAt: 'desc' }],
  });
}

export async function listAdminObjections(filters: {
  examId?: string;
  status?: ObjectionStatus;
}) {
  return prisma.objection.findMany({
    where: {
      ...(filters.examId ? { examId: filters.examId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
    },
    include: {
      payments: true,
      auditLogs: { orderBy: [{ createdAt: 'asc' }] },
    },
    orderBy: [{ createdAt: 'desc' }],
  });
}
