import crypto from 'crypto';
import { Queue, UnrecoverableError } from 'bullmq';
import {
  AdmitCardJobStatus,
  AdmitCardStatus,
  AllocationStatus,
  Prisma,
} from '../../generated/prisma';
import { createEventEnvelope, EVENT_TYPES, QUEUE_NAMES } from '../config/contracts';
import { defaultObjectStorage, MINIO_BUCKET, ObjectStorageAdapter } from '../config/minio';
import { prisma } from '../config/prisma';
import { redisConnectionOptions } from '../config/redis';
import { enqueueOutboxEvent } from '../outbox/writer';
import { computeSha256Hex, renderAdmitCardPdf } from './pdf';

export const BULK_ADMIT_CARD_PRIORITY = 10;
export const REGENERATE_ADMIT_CARD_PRIORITY = 1;
export const ADMIT_CARD_JOB_MAX_ATTEMPTS = 5;

export interface AdmitCardJobPayload {
  jobRecordId: string;
  examId: string;
  applicationId: string;
  candidateId: string;
  allocationId: string;
  targetVersion: number;
  isRegeneration: boolean;
  correlationId: string;
  reason?: string;
}

export interface AdmitCardQueueAdapter {
  add(
    name: string,
    data: AdmitCardJobPayload,
    opts?: {
      jobId?: string;
      priority?: number;
      attempts?: number;
      backoff?: { type: string; delay: number };
      removeOnComplete?: boolean | number;
      removeOnFail?: boolean | number;
    }
  ): Promise<unknown>;
  getJobCounts?(): Promise<Record<string, number>>;
  close(): Promise<void>;
}

export class AdmitCardPrerequisiteError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 404) {
    super(message);
    this.name = 'AdmitCardPrerequisiteError';
    this.statusCode = statusCode;
  }
}

export class AdmitCardForbiddenError extends Error {
  public readonly statusCode = 403;

  constructor(message = 'You do not have permission to access this admit card') {
    super(message);
    this.name = 'AdmitCardForbiddenError';
  }
}

export class AdmitCardNotFoundError extends Error {
  public readonly statusCode = 404;

  constructor(message = 'Issued admit card not found for this application') {
    super(message);
    this.name = 'AdmitCardNotFoundError';
  }
}

export class AdmitCardIntegrityError extends Error {
  public readonly statusCode = 500;

  constructor(message = 'Stored admit card integrity verification failed') {
    super(message);
    this.name = 'AdmitCardIntegrityError';
  }
}

export function buildAdmitCardObjectKey(
  examId: string,
  applicationId: string,
  version: number
): string {
  return `admit-cards/${examId}/${applicationId}/v${version}.pdf`;
}

export function buildAdmitCardBullMqJobId(
  examId: string,
  applicationId: string,
  version: number
): string {
  return `admit__${examId}__${applicationId}__v${version}`;
}

export function createAdmitCardBullMqQueue(): AdmitCardQueueAdapter {
  const q = new Queue<AdmitCardJobPayload>(QUEUE_NAMES.ADMIT_CARD_JOBS, {
    connection: redisConnectionOptions,
  });
  return {
    add: (name, data, opts) => q.add(name, data, opts),
    getJobCounts: () =>
      q.getJobCounts('waiting', 'active', 'prioritized', 'delayed', 'completed', 'failed'),
    close: () => q.close(),
  };
}

function enqueueJobOpts(jobId: string, priority: number) {
  return {
    jobId,
    priority,
    attempts: ADMIT_CARD_JOB_MAX_ATTEMPTS,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: 1000,
    removeOnFail: 5000,
  };
}

/**
 * Enqueues normal-priority bulk admit-card generation jobs for all eligible allocated
 * applications in an exam (verified against ConfirmedApplicationRef + ExamRef).
 */
export async function enqueueBulkAdmitCardGeneration(
  examId: string,
  deps?: { queue?: AdmitCardQueueAdapter }
) {
  const examRef = await prisma.examRef.findUnique({ where: { sourceExamId: examId } });
  if (!examRef) {
    throw new AdmitCardPrerequisiteError(
      'ExamRef not found in exam_ops_db; sync ExamCatalogUpserted before generating admit cards',
      404
    );
  }

  const allocations = await prisma.centreAllocation.findMany({
    where: { examId },
    include: {
      admitCards: {
        orderBy: { version: 'desc' },
        select: { id: true, version: true, status: true },
      },
    },
    orderBy: { applicationId: 'asc' },
  });

  if (allocations.length === 0) {
    throw new AdmitCardPrerequisiteError('No centre allocations found for this exam', 404);
  }

  const confirmedRefs = await prisma.confirmedApplicationRef.findMany({
    where: {
      examId,
      applicationId: { in: allocations.map((a) => a.applicationId) },
    },
    select: { applicationId: true, candidateId: true },
  });
  const confirmedByAppId = new Map(confirmedRefs.map((c) => [c.applicationId, c]));

  const ownQueue = deps?.queue ? null : createAdmitCardBullMqQueue();
  const queue = deps?.queue ?? ownQueue!;

  let eligible = 0;
  let queued = 0;
  let alreadyIssued = 0;
  let skippedIneligible = 0;
  const jobs: any[] = [];

  try {
    for (const alloc of allocations) {
      const confirmed = confirmedByAppId.get(alloc.applicationId);
      if (
        alloc.allocationStatus !== AllocationStatus.ALLOCATED ||
        !confirmed ||
        confirmed.candidateId !== alloc.candidateId
      ) {
        skippedIneligible += 1;
        continue;
      }

      eligible += 1;

      const hasIssued = alloc.admitCards.some((card) => card.status === AdmitCardStatus.ISSUED);
      if (hasIssued) {
        alreadyIssued += 1;
        continue;
      }

      const maxVersion = alloc.admitCards[0]?.version ?? 0;
      const targetVersion = maxVersion + 1;
      const bullmqJobId = buildAdmitCardBullMqJobId(examId, alloc.applicationId, targetVersion);
      const correlationId = crypto.randomUUID();

      let jobRecord = await prisma.admitCardJob.findUnique({ where: { bullmqJobId } });
      if (!jobRecord) {
        try {
          jobRecord = await prisma.admitCardJob.create({
            data: {
              allocationId: alloc.id,
              applicationId: alloc.applicationId,
              candidateId: alloc.candidateId,
              examId,
              targetVersion,
              priority: BULK_ADMIT_CARD_PRIORITY,
              isRegeneration: false,
              bullmqJobId,
              correlationId,
              status: AdmitCardJobStatus.QUEUED,
            },
          });
        } catch (err) {
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            jobRecord = await prisma.admitCardJob.findUnique({ where: { bullmqJobId } });
          } else {
            throw err;
          }
        }
      } else if (jobRecord.status === AdmitCardJobStatus.FAILED) {
        jobRecord = await prisma.admitCardJob.update({
          where: { id: jobRecord.id },
          data: { status: AdmitCardJobStatus.QUEUED, lastError: null },
        });
      }

      if (!jobRecord) continue;

      if (jobRecord.status !== AdmitCardJobStatus.ISSUED) {
        await queue.add(
          'GenerateAdmitCard',
          {
            jobRecordId: jobRecord.id,
            examId,
            applicationId: alloc.applicationId,
            candidateId: alloc.candidateId,
            allocationId: alloc.id,
            targetVersion,
            isRegeneration: false,
            correlationId: jobRecord.correlationId,
          },
          enqueueJobOpts(bullmqJobId, BULK_ADMIT_CARD_PRIORITY)
        );
        queued += 1;
      }

      jobs.push(jobRecord);
    }

    return {
      examId,
      summary: { eligible, queued, alreadyIssued, skippedIneligible },
      jobs,
    };
  } finally {
    if (ownQueue) {
      await ownQueue.close();
    }
  }
}

/**
 * Enqueues a high-priority regeneration job creating a new admit-card version
 * without destroying prior versions.
 */
export async function enqueuePriorityRegeneration(
  input: { examId: string; applicationId: string; reason?: string },
  deps?: { queue?: AdmitCardQueueAdapter }
) {
  const [examRef, confirmedRef, allocation] = await Promise.all([
    prisma.examRef.findUnique({ where: { sourceExamId: input.examId } }),
    prisma.confirmedApplicationRef.findUnique({ where: { applicationId: input.applicationId } }),
    prisma.centreAllocation.findUnique({
      where: {
        examId_applicationId: {
          examId: input.examId,
          applicationId: input.applicationId,
        },
      },
      include: {
        admitCards: {
          orderBy: { version: 'desc' },
          take: 1,
          select: { version: true },
        },
      },
    }),
  ]);

  if (!examRef) {
    throw new AdmitCardPrerequisiteError('ExamRef not found in exam_ops_db', 404);
  }
  if (!confirmedRef || confirmedRef.examId !== input.examId) {
    throw new AdmitCardPrerequisiteError(
      'ConfirmedApplicationRef not found for this exam and application',
      409
    );
  }
  if (!allocation || allocation.allocationStatus !== AllocationStatus.ALLOCATED) {
    throw new AdmitCardPrerequisiteError(
      'Valid active centre allocation not found for this application',
      409
    );
  }
  if (allocation.candidateId !== confirmedRef.candidateId) {
    throw new AdmitCardPrerequisiteError(
      'Candidate ID mismatch between ConfirmedApplicationRef and CentreAllocation',
      409
    );
  }

  const maxCardVersion = allocation.admitCards[0]?.version ?? 0;
  const maxQueuedJob = await prisma.admitCardJob.findFirst({
    where: {
      allocationId: allocation.id,
      status: { in: [AdmitCardJobStatus.QUEUED, AdmitCardJobStatus.PROCESSING] },
    },
    orderBy: { targetVersion: 'desc' },
    select: { targetVersion: true },
  });

  const targetVersion = Math.max(maxCardVersion, maxQueuedJob?.targetVersion ?? 0) + 1;
  const bullmqJobId = buildAdmitCardBullMqJobId(input.examId, input.applicationId, targetVersion);
  const correlationId = crypto.randomUUID();

  const jobRecord = await prisma.admitCardJob.create({
    data: {
      allocationId: allocation.id,
      applicationId: input.applicationId,
      candidateId: allocation.candidateId,
      examId: input.examId,
      targetVersion,
      priority: REGENERATE_ADMIT_CARD_PRIORITY,
      isRegeneration: true,
      bullmqJobId,
      correlationId,
      reason: input.reason ?? null,
      status: AdmitCardJobStatus.QUEUED,
    },
  });

  const ownQueue = deps?.queue ? null : createAdmitCardBullMqQueue();
  const queue = deps?.queue ?? ownQueue!;

  try {
    await queue.add(
      'RegenerateAdmitCard',
      {
        jobRecordId: jobRecord.id,
        examId: input.examId,
        applicationId: input.applicationId,
        candidateId: allocation.candidateId,
        allocationId: allocation.id,
        targetVersion,
        isRegeneration: true,
        correlationId,
        reason: input.reason,
      },
      enqueueJobOpts(bullmqJobId, REGENERATE_ADMIT_CARD_PRIORITY)
    );
  } finally {
    if (ownQueue) {
      await ownQueue.close();
    }
  }

  return jobRecord;
}

/**
 * Worker processor executing at-least-once AdmitCard PDF rendering, Silo storage,
 * and idempotent database persistence.
 */
export async function processAdmitCardJob(
  payload: AdmitCardJobPayload,
  deps?: {
    storage?: ObjectStorageAdapter;
    logger?: Pick<Console, 'log' | 'warn' | 'error'>;
    now?: Date;
  }
) {
  const storage = deps?.storage ?? defaultObjectStorage;
  const logger = deps?.logger ?? console;
  const now = deps?.now ?? new Date();

  const updateJobState = async (data: Prisma.AdmitCardJobUpdateManyMutationInput) => {
    await prisma.admitCardJob
      .updateMany({
        where: { id: payload.jobRecordId },
        data,
      })
      .catch(() => {});
  };

  await updateJobState({
    status: AdmitCardJobStatus.PROCESSING,
    attempts: { increment: 1 },
    startedAt: now,
    lastError: null,
  });

  try {
    const [examRef, confirmedRef, allocation] = await Promise.all([
      prisma.examRef.findUnique({ where: { sourceExamId: payload.examId } }),
      prisma.confirmedApplicationRef.findUnique({ where: { applicationId: payload.applicationId } }),
      prisma.centreAllocation.findUnique({
        where: {
          examId_applicationId: {
            examId: payload.examId,
            applicationId: payload.applicationId,
          },
        },
        include: {
          centre: true,
          admitCards: {
            orderBy: { version: 'desc' },
          },
        },
      }),
    ]);

    if (!examRef || !confirmedRef || !allocation) {
      throw new UnrecoverableError(
        `Missing prerequisite for admit card generation (examRef=${Boolean(examRef)}, confirmedRef=${Boolean(confirmedRef)}, allocation=${Boolean(allocation)}, correlationId=${payload.correlationId})`
      );
    }

    if (
      allocation.allocationStatus !== AllocationStatus.ALLOCATED ||
      confirmedRef.examId !== payload.examId ||
      confirmedRef.candidateId !== allocation.candidateId
    ) {
      throw new UnrecoverableError(
        `Ineligible or withdrawn allocation for applicationId=${payload.applicationId} correlationId=${payload.correlationId}`
      );
    }

    // Idempotent shortcut if this exact version or an active card (for non-regen) already exists
    const existingExact = allocation.admitCards.find(
      (c) => c.version === payload.targetVersion && c.status === AdmitCardStatus.ISSUED
    );
    const existingActive = allocation.admitCards.find((c) => c.status === AdmitCardStatus.ISSUED);

    if (existingExact || (!payload.isRegeneration && existingActive)) {
      const preserved = existingExact ?? existingActive!;
      await updateJobState({
        status: AdmitCardJobStatus.ISSUED,
        admitCardId: preserved.id,
        completedAt: preserved.issuedAt ?? now,
        lastError: null,
      });
      logger.log(
        `[admit-card-worker] Preserved existing active admit card id=${preserved.id} version=v${preserved.version} applicationId=${payload.applicationId} correlationId=${payload.correlationId}`
      );
      return { status: 'already_issued' as const, admitCard: preserved };
    }

    const pdfBuffer = renderAdmitCardPdf({
      candidateName: confirmedRef.candidateFullName,
      applicationNumber: confirmedRef.applicationNumber,
      examTitle: examRef.title,
      examCode: examRef.examCode,
      rollNumber: allocation.rollNumber,
      centreCode: allocation.centre.centreCode,
      centreName: allocation.centre.name,
      centreAddress: allocation.centre.address,
      district: allocation.centre.district,
      seatNumber: allocation.seatNumber,
      version: payload.targetVersion,
      issuedAt: now,
    });

    const checksumSha256 = computeSha256Hex(pdfBuffer);
    const objectKey = buildAdmitCardObjectKey(
      payload.examId,
      payload.applicationId,
      payload.targetVersion
    );

    await storage.uploadPdf(objectKey, pdfBuffer, {
      'x-amz-meta-sha256': checksumSha256,
      'x-amz-meta-correlation-id': payload.correlationId,
    });

    const txResult = await prisma.$transaction(async (tx) => {
      // Lock allocation row to prevent concurrent duplicate active ISSUED admit cards
      await tx.$executeRaw`SELECT id FROM "centre_allocations" WHERE id = ${allocation.id}::uuid FOR UPDATE`;

      const currentIssued = await tx.admitCard.findFirst({
        where: { allocationId: allocation.id, status: AdmitCardStatus.ISSUED },
      });

      if (currentIssued && !payload.isRegeneration) {
        await tx.admitCardJob.updateMany({
          where: { id: payload.jobRecordId },
          data: {
            status: AdmitCardJobStatus.ISSUED,
            admitCardId: currentIssued.id,
            completedAt: currentIssued.issuedAt ?? now,
            lastError: null,
          },
        });
        return { status: 'already_issued' as const, admitCard: currentIssued };
      }

      const exactVersionRow = await tx.admitCard.findUnique({
        where: {
          allocationId_version: {
            allocationId: allocation.id,
            version: payload.targetVersion,
          },
        },
      });

      if (exactVersionRow && exactVersionRow.status === AdmitCardStatus.ISSUED) {
        await tx.admitCardJob.updateMany({
          where: { id: payload.jobRecordId },
          data: {
            status: AdmitCardJobStatus.ISSUED,
            admitCardId: exactVersionRow.id,
            completedAt: exactVersionRow.issuedAt ?? now,
            lastError: null,
          },
        });
        return { status: 'already_issued' as const, admitCard: exactVersionRow };
      }

      if (currentIssued && payload.isRegeneration) {
        await tx.admitCard.updateMany({
          where: {
            allocationId: allocation.id,
            status: AdmitCardStatus.ISSUED,
          },
          data: { status: AdmitCardStatus.REVOKED },
        });
      }

      const createdCard = await tx.admitCard.create({
        data: {
          allocationId: allocation.id,
          applicationId: payload.applicationId,
          candidateId: allocation.candidateId,
          examId: payload.examId,
          version: payload.targetVersion,
          status: AdmitCardStatus.ISSUED,
          objectKey,
          checksumSha256,
          issuedAt: now,
        },
      });

      await tx.admitCardJob.updateMany({
        where: { id: payload.jobRecordId },
        data: {
          status: AdmitCardJobStatus.ISSUED,
          admitCardId: createdCard.id,
          completedAt: now,
          lastError: null,
        },
      });

      const admitCardEvent = createEventEnvelope({
        eventType: EVENT_TYPES.ADMIT_CARD_ISSUED,
        aggregateId: createdCard.id,
        aggregateSequence: createdCard.version,
        correlationId: payload.correlationId,
        occurredAt: now.toISOString(),
        payload: {
          admitCardId: createdCard.id,
          examId: payload.examId,
          applicationId: payload.applicationId,
          candidateId: allocation.candidateId,
          centreId: allocation.centreId,
          rollNumber: allocation.rollNumber,
          s3Bucket: MINIO_BUCKET,
          s3Key: objectKey,
          checksumSha256,
          issuedAt: now.toISOString(),
          admitCardVersion: createdCard.version,
          isRegeneration: payload.isRegeneration,
          candidateName: confirmedRef.candidateFullName,
          ...(confirmedRef.candidateEmail ? { candidateEmail: confirmedRef.candidateEmail } : {}),
          ...(confirmedRef.candidatePhone ? { candidatePhone: confirmedRef.candidatePhone } : {}),
          examCode: examRef.examCode,
          examTitle: examRef.title,
        },
      });

      await enqueueOutboxEvent(tx, {
        aggregateType: 'AdmitCard',
        event: admitCardEvent,
      });

      return { status: 'issued' as const, admitCard: createdCard };
    });

    logger.log(
      `[admit-card-worker] ${txResult.status === 'issued' ? 'Issued' : 'Reused'} admit card id=${txResult.admitCard.id} version=v${txResult.admitCard.version} applicationId=${payload.applicationId} correlationId=${payload.correlationId}`
    );

    return txResult;
  } catch (error) {
    const safeMsg = (error instanceof Error ? error.message : String(error)).slice(0, 480);
    await updateJobState({
      status: AdmitCardJobStatus.FAILED,
      lastError: safeMsg,
    });
    throw error;
  }
}

export async function listAdmitCardJobs(
  filter: { examId?: string; applicationId?: string; status?: AdmitCardJobStatus },
  deps?: { queue?: AdmitCardQueueAdapter }
) {
  const where: Prisma.AdmitCardJobWhereInput = {};
  if (filter.examId) where.examId = filter.examId;
  if (filter.applicationId) where.applicationId = filter.applicationId;
  if (filter.status) where.status = filter.status;

  const jobs = await prisma.admitCardJob.findMany({
    where,
    orderBy: [{ priority: 'asc' }, { queuedAt: 'desc' }],
    take: 200,
  });

  const ownQueue = deps?.queue ? null : createAdmitCardBullMqQueue();
  const queue = deps?.queue ?? ownQueue!;
  let queueCounts: Record<string, number> | undefined;
  try {
    queueCounts = queue.getJobCounts ? await queue.getJobCounts() : undefined;
  } finally {
    if (ownQueue) {
      await ownQueue.close();
    }
  }

  return { jobs, queueCounts };
}

/**
 * Fetches candidate's active ISSUED admit card metadata and verifies ownership.
 */
export async function getCandidateIssuedAdmitCard(candidateId: string, applicationId: string) {
  const allocation = await prisma.centreAllocation.findFirst({
    where: { applicationId },
    include: {
      centre: {
        select: { centreCode: true, name: true, district: true },
      },
      admitCards: {
        where: { status: AdmitCardStatus.ISSUED },
        orderBy: { version: 'desc' },
        take: 1,
      },
    },
  });

  if (!allocation) {
    throw new AdmitCardNotFoundError();
  }

  if (allocation.candidateId !== candidateId) {
    throw new AdmitCardForbiddenError();
  }

  if (allocation.allocationStatus !== AllocationStatus.ALLOCATED || allocation.admitCards.length === 0) {
    throw new AdmitCardNotFoundError();
  }

  const card = allocation.admitCards[0];
  return {
    card,
    allocation,
  };
}

/**
 * Downloads the candidate's active ISSUED admit card PDF from Silo and verifies SHA-256 integrity.
 */
export async function downloadCandidateAdmitCardPdf(
  candidateId: string,
  applicationId: string,
  deps?: { storage?: ObjectStorageAdapter }
) {
  const storage = deps?.storage ?? defaultObjectStorage;
  const { card, allocation } = await getCandidateIssuedAdmitCard(candidateId, applicationId);

  const buffer = await storage.getPdfBuffer(card.objectKey);
  const actualSha256 = computeSha256Hex(buffer);
  if (actualSha256 !== card.checksumSha256) {
    throw new AdmitCardIntegrityError(
      `SHA-256 checksum mismatch for admit card ${card.id} (expected ${card.checksumSha256}, got ${actualSha256})`
    );
  }

  return {
    buffer,
    filename: `admit-card-${allocation.rollNumber}-v${card.version}.pdf`,
    checksumSha256: card.checksumSha256,
    version: card.version,
  };
}
