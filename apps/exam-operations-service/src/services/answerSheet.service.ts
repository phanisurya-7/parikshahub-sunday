import crypto from 'crypto';
import {
  AllocationStatus,
  AnswerSheetUpload,
  AnswerSheetUploadStatus,
  ManualReviewDecision,
  Prisma,
} from '../../generated/prisma';
import { createEventEnvelope, EVENT_TYPES } from '../config/contracts';
import {
  defaultObjectStorage,
  MINIO_BUCKET,
  ObjectStorageAdapter,
} from '../config/minio';
import { prisma } from '../config/prisma';
import { enqueueOutboxEvent } from '../outbox/writer';
import {
  InitiateUploadInput,
  ListUploadsQueryInput,
  QuarantineReviewInput,
  UploadChunkBodyInput,
} from '../validators/answerSheet.validator';

export class AnswerSheetError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'AnswerSheetError';
  }
}

const MIME_EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'application/json': 'json',
};

const VALID_UPLOAD_STATUSES: AnswerSheetUploadStatus[] = [
  AnswerSheetUploadStatus.UPLOADED,
  AnswerSheetUploadStatus.PROCESSING,
  AnswerSheetUploadStatus.COMPLETED,
];

function computeSha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex').toLowerCase();
}

function buildStagingChunkKey(examId: string, uploadId: string, chunkIndex: number): string {
  return `answer-sheets/staging/${examId}/${uploadId}/chunk_${chunkIndex}.part`;
}

function buildImmutableObjectKey(
  examId: string,
  applicationId: string,
  uploadId: string,
  mimeType: string
): string {
  const ext = MIME_EXTENSIONS[mimeType] ?? 'bin';
  return `answer-sheets/immutable/${examId}/${applicationId}/${uploadId}.${ext}`;
}

function buildQuarantineObjectKey(examId: string, applicationId: string, uploadId: string): string {
  return `answer-sheets/quarantine/${examId}/${applicationId}/${uploadId}.corrupt`;
}

/**
 * Validates decoded file structure / magic bytes for the declared MIME type so
 * corrupt payloads are detected and quarantined before emitting domain events.
 */
export function validateFileContentSignature(mimeType: string, buffer: Buffer): string | null {
  if (buffer.length === 0) {
    return 'Assembled answer-sheet file is empty';
  }

  if (mimeType === 'application/pdf') {
    if (!buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
      return 'Corrupt PDF header: expected %PDF- signature';
    }
    return null;
  }

  if (mimeType === 'image/png') {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buffer.length < 8 || !buffer.subarray(0, 8).equals(pngSig)) {
      return 'Corrupt PNG header signature';
    }
    return null;
  }

  if (mimeType === 'image/jpeg') {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      return 'Corrupt JPEG header signature';
    }
    return null;
  }

  if (mimeType === 'application/json') {
    try {
      const parsed = JSON.parse(buffer.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return 'Corrupt JSON answer sheet: root payload must be an object';
      }
      return null;
    } catch {
      return 'Corrupt JSON answer sheet: malformed JSON payload';
    }
  }

  return `Unsupported mimeType: ${mimeType}`;
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

/**
 * Initiates a resumable answer-sheet upload or returns existing resumable state
 * when called again with the same idempotencyKey.
 */
export async function initiateAnswerSheetUpload(input: InitiateUploadInput) {
  const idempotencyKey =
    input.idempotencyKey ?? `${input.examId}__${input.applicationId}__${input.expectedSha256}`;

  const existingByKey = await prisma.answerSheetUpload.findUnique({
    where: { idempotencyKey },
    include: { chunks: { orderBy: { chunkIndex: 'asc' }, select: { chunkIndex: true } } },
  });

  if (existingByKey) {
    if (
      existingByKey.examId !== input.examId ||
      existingByKey.applicationId !== input.applicationId ||
      existingByKey.expectedSha256 !== input.expectedSha256 ||
      existingByKey.totalChunks !== input.totalChunks ||
      existingByKey.totalSizeBytes !== input.totalSizeBytes ||
      existingByKey.mimeType !== input.mimeType
    ) {
      throw new AnswerSheetError(
        'Idempotency key already exists with different upload metadata',
        409
      );
    }

    if (existingByKey.status === AnswerSheetUploadStatus.QUARANTINED) {
      throw new AnswerSheetError(
        'Upload was quarantined and requires manual review',
        409,
        { uploadId: existingByKey.id, quarantineReason: existingByKey.quarantineReason }
      );
    }

    return {
      resumed: true,
      alreadyCompleted: VALID_UPLOAD_STATUSES.includes(existingByKey.status),
      upload: existingByKey,
      uploadedChunks: existingByKey.chunks.map((c) => c.chunkIndex),
    };
  }

  const confirmedApp = await prisma.confirmedApplicationRef.findUnique({
    where: { applicationId: input.applicationId },
  });
  if (!confirmedApp || confirmedApp.examId !== input.examId) {
    throw new AnswerSheetError(
      'Confirmed application reference not found for this exam',
      404
    );
  }

  const allocation = await prisma.centreAllocation.findUnique({
    where: {
      examId_applicationId: {
        examId: input.examId,
        applicationId: input.applicationId,
      },
    },
  });
  if (!allocation || allocation.allocationStatus !== AllocationStatus.ALLOCATED) {
    throw new AnswerSheetError(
      'Active centre allocation not found for this confirmed application',
      409
    );
  }

  const existingAppUpload = await prisma.answerSheetUpload.findFirst({
    where: {
      examId: input.examId,
      applicationId: input.applicationId,
      status: { in: VALID_UPLOAD_STATUSES },
    },
  });
  if (existingAppUpload) {
    throw new AnswerSheetError(
      'A valid answer sheet has already been uploaded for this application',
      409,
      { existingUploadId: existingAppUpload.id }
    );
  }

  const duplicateChecksum = await prisma.answerSheetUpload.findFirst({
    where: {
      examId: input.examId,
      actualSha256: input.expectedSha256,
      status: { in: VALID_UPLOAD_STATUSES },
    },
  });
  if (duplicateChecksum) {
    throw new AnswerSheetError(
      'Duplicate answer-sheet checksum detected within this exam',
      409,
      { conflictingUploadId: duplicateChecksum.id }
    );
  }

  try {
    const upload = await prisma.answerSheetUpload.create({
      data: {
        examId: input.examId,
        applicationId: input.applicationId,
        candidateId: confirmedApp.candidateId,
        allocationId: allocation.id,
        rollNumber: allocation.rollNumber,
        idempotencyKey,
        mimeType: input.mimeType,
        totalChunks: input.totalChunks,
        totalSizeBytes: input.totalSizeBytes,
        expectedSha256: input.expectedSha256,
        status: AnswerSheetUploadStatus.INITIATED,
      },
    });

    return {
      resumed: false,
      alreadyCompleted: false,
      upload,
      uploadedChunks: [] as number[],
    };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new AnswerSheetError('Duplicate answer-sheet upload request', 409);
    }
    throw error;
  }
}

/**
 * Uploads or resumes a single chunk for an active answer-sheet upload session.
 */
export async function uploadAnswerSheetChunk(
  uploadId: string,
  chunkIndex: number,
  body: UploadChunkBodyInput,
  storage: ObjectStorageAdapter = defaultObjectStorage
) {
  const upload = await prisma.answerSheetUpload.findUnique({ where: { id: uploadId } });
  if (!upload) {
    throw new AnswerSheetError('Answer sheet upload session not found', 404);
  }

  if (chunkIndex < 0 || chunkIndex >= upload.totalChunks) {
    throw new AnswerSheetError(
      `chunkIndex must be between 0 and ${upload.totalChunks - 1}`,
      400
    );
  }

  if (VALID_UPLOAD_STATUSES.includes(upload.status)) {
    throw new AnswerSheetError('Upload is already completed and immutable', 409);
  }

  if (upload.status === AnswerSheetUploadStatus.QUARANTINED) {
    throw new AnswerSheetError('Upload is quarantined and cannot accept chunks', 409);
  }

  if (upload.status === AnswerSheetUploadStatus.FAILED) {
    throw new AnswerSheetError('Upload failed review and cannot accept chunks', 409);
  }

  const chunkBuffer = Buffer.from(body.dataBase64, 'base64');
  if (chunkBuffer.length === 0) {
    throw new AnswerSheetError('Chunk dataBase64 decoded to an empty buffer', 400);
  }

  const actualChunkSha256 = computeSha256Hex(chunkBuffer);
  if (body.chunkSha256 && body.chunkSha256 !== actualChunkSha256) {
    throw new AnswerSheetError(
      `Chunk ${chunkIndex} SHA-256 mismatch (expected ${body.chunkSha256}, got ${actualChunkSha256})`,
      400
    );
  }

  const stagingKey = buildStagingChunkKey(upload.examId, upload.id, chunkIndex);
  await storage.putObjectBuffer(stagingKey, chunkBuffer, 'application/octet-stream', {
    uploadId: upload.id,
    chunkIndex: String(chunkIndex),
    sha256: actualChunkSha256,
  });

  const uploadedCount = await prisma.$transaction(async (tx) => {
    await tx.answerSheetChunk.upsert({
      where: { uploadId_chunkIndex: { uploadId: upload.id, chunkIndex } },
      update: {
        chunkSha256: actualChunkSha256,
        byteLength: chunkBuffer.length,
        objectKey: stagingKey,
        uploadedAt: new Date(),
      },
      create: {
        uploadId: upload.id,
        chunkIndex,
        chunkSha256: actualChunkSha256,
        byteLength: chunkBuffer.length,
        objectKey: stagingKey,
      },
    });

    if (upload.status === AnswerSheetUploadStatus.INITIATED) {
      await tx.answerSheetUpload.update({
        where: { id: upload.id },
        data: { status: AnswerSheetUploadStatus.UPLOADING },
      });
    }

    return tx.answerSheetChunk.count({ where: { uploadId: upload.id } });
  });

  return {
    uploadId: upload.id,
    chunkIndex,
    chunkSha256: actualChunkSha256,
    byteLength: chunkBuffer.length,
    uploadedCount,
    totalChunks: upload.totalChunks,
  };
}

/**
 * Fetches upload status and currently persisted chunk indices for resume support.
 */
export async function getAnswerSheetUploadStatus(uploadId: string) {
  const upload = await prisma.answerSheetUpload.findUnique({
    where: { id: uploadId },
    include: { chunks: { orderBy: { chunkIndex: 'asc' }, select: { chunkIndex: true } } },
  });
  if (!upload) {
    throw new AnswerSheetError('Answer sheet upload session not found', 404);
  }

  const { chunks, ...meta } = upload;
  return {
    upload: meta,
    uploadedChunks: chunks.map((c) => c.chunkIndex),
  };
}

export async function listAnswerSheetUploads(filters: ListUploadsQueryInput) {
  return prisma.answerSheetUpload.findMany({
    where: {
      ...(filters.examId ? { examId: filters.examId } : {}),
      ...(filters.applicationId ? { applicationId: filters.applicationId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
    },
    orderBy: [{ createdAt: 'desc' }],
  });
}

async function quarantineUpload(
  upload: AnswerSheetUpload,
  assembled: Buffer,
  actualSha256: string,
  reason: string,
  stagingKeys: string[],
  storage: ObjectStorageAdapter
): Promise<{ upload: AnswerSheetUpload; reason: string }> {
  const quarantineKey = buildQuarantineObjectKey(
    upload.examId,
    upload.applicationId,
    upload.id
  );
  await storage.putObjectBuffer(quarantineKey, assembled, upload.mimeType, {
    uploadId: upload.id,
    quarantineReason: reason.slice(0, 200),
    actualSha256,
  });

  await Promise.all(stagingKeys.map((k) => storage.removeObjectSafe(k)));

  const updated = await prisma.answerSheetUpload.update({
    where: { id: upload.id },
    data: {
      status: AnswerSheetUploadStatus.QUARANTINED,
      reviewStatus: ManualReviewDecision.PENDING_REVIEW,
      actualSha256,
      objectKey: quarantineKey,
      quarantineReason: reason.slice(0, 500),
    },
  });

  return { upload: updated, reason };
}

/**
 * Assembles staged chunks, verifies size, SHA-256 checksum, and file header integrity,
 * quarantining corrupt payloads or committing an immutable Silo object + outbox event.
 */
export async function completeAnswerSheetUpload(
  uploadId: string,
  storage: ObjectStorageAdapter = defaultObjectStorage
) {
  const upload = await prisma.answerSheetUpload.findUnique({
    where: { id: uploadId },
    include: { chunks: { orderBy: { chunkIndex: 'asc' } } },
  });
  if (!upload) {
    throw new AnswerSheetError('Answer sheet upload session not found', 404);
  }

  if (VALID_UPLOAD_STATUSES.includes(upload.status)) {
    const { chunks: _chunks, ...meta } = upload;
    return {
      idempotent: true,
      quarantined: false,
      upload: meta,
      outboxEventId: null as string | null,
    };
  }

  if (upload.status === AnswerSheetUploadStatus.QUARANTINED) {
    throw new AnswerSheetError(
      'Upload is quarantined and requires manual review',
      422,
      { quarantineReason: upload.quarantineReason }
    );
  }

  const presentIndices = new Set(upload.chunks.map((c) => c.chunkIndex));
  const missingChunks: number[] = [];
  for (let i = 0; i < upload.totalChunks; i += 1) {
    if (!presentIndices.has(i)) {
      missingChunks.push(i);
    }
  }
  if (missingChunks.length > 0) {
    throw new AnswerSheetError('Cannot complete upload with missing chunks', 400, {
      missingChunks,
    });
  }

  const chunkBuffers = await Promise.all(
    upload.chunks.map((chunk) => storage.getObjectBuffer(chunk.objectKey))
  );
  const assembled = Buffer.concat(chunkBuffers);
  const actualSha256 = computeSha256Hex(assembled);
  const stagingKeys = upload.chunks.map((c) => c.objectKey);

  let corruptionReason: string | null = null;
  if (assembled.length !== upload.totalSizeBytes) {
    corruptionReason = `Total byte size mismatch: expected ${upload.totalSizeBytes}, got ${assembled.length}`;
  } else if (actualSha256 !== upload.expectedSha256.toLowerCase()) {
    corruptionReason = `SHA-256 checksum mismatch: expected ${upload.expectedSha256}, got ${actualSha256}`;
  } else {
    corruptionReason = validateFileContentSignature(upload.mimeType, assembled);
  }

  if (corruptionReason) {
    const quarantinedResult = await quarantineUpload(
      upload,
      assembled,
      actualSha256,
      corruptionReason,
      stagingKeys,
      storage
    );
    throw new AnswerSheetError(
      'Answer sheet failed integrity validation and was quarantined',
      422,
      {
        quarantined: true,
        reason: quarantinedResult.reason,
        upload: quarantinedResult.upload,
      }
    );
  }

  const immutableKey = buildImmutableObjectKey(
    upload.examId,
    upload.applicationId,
    upload.id,
    upload.mimeType
  );

  await storage.putObjectBuffer(immutableKey, assembled, upload.mimeType, {
    examId: upload.examId,
    applicationId: upload.applicationId,
    rollNumber: upload.rollNumber,
    sha256: actualSha256,
  });

  await Promise.all(stagingKeys.map((k) => storage.removeObjectSafe(k)));

  const now = new Date();
  const event = createEventEnvelope({
    eventType: EVENT_TYPES.ANSWER_SHEET_UPLOADED,
    aggregateId: upload.id,
    correlationId: upload.id,
    occurredAt: now.toISOString(),
    payload: {
      uploadId: upload.id,
      examId: upload.examId,
      applicationId: upload.applicationId,
      rollNumber: upload.rollNumber,
      s3Bucket: MINIO_BUCKET,
      s3Key: immutableKey,
      checksumSha256: actualSha256,
      uploadedAt: now.toISOString(),
    },
  });

  try {
    const finalized = await prisma.$transaction(async (tx) => {
      const updated = await tx.answerSheetUpload.update({
        where: { id: upload.id },
        data: {
          status: AnswerSheetUploadStatus.UPLOADED,
          actualSha256,
          objectKey: immutableKey,
          completedAt: now,
        },
      });

      await enqueueOutboxEvent(tx, {
        aggregateType: 'AnswerSheetUpload',
        event,
      });

      return updated;
    });

    return {
      idempotent: false,
      quarantined: false,
      upload: finalized,
      outboxEventId: event.eventId,
    };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new AnswerSheetError(
        'Duplicate valid answer sheet or checksum already exists for this exam',
        409
      );
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new AnswerSheetError('Database conflict finalizing upload', 409);
    }
    throw error;
  }
}

/**
 * Records an admin manual review decision on a quarantined answer-sheet upload.
 */
export async function reviewQuarantinedUpload(
  uploadId: string,
  input: QuarantineReviewInput
): Promise<AnswerSheetUpload> {
  const upload = await prisma.answerSheetUpload.findUnique({ where: { id: uploadId } });
  if (!upload) {
    throw new AnswerSheetError('Answer sheet upload session not found', 404);
  }

  if (upload.status !== AnswerSheetUploadStatus.QUARANTINED) {
    throw new AnswerSheetError('Only quarantined uploads can undergo quarantine review', 409);
  }

  const nextStatus =
    input.decision === 'REJECTED'
      ? AnswerSheetUploadStatus.FAILED
      : AnswerSheetUploadStatus.QUARANTINED;

  return prisma.answerSheetUpload.update({
    where: { id: upload.id },
    data: {
      reviewStatus:
        input.decision === 'APPROVED'
          ? ManualReviewDecision.APPROVED
          : ManualReviewDecision.REJECTED,
      reviewDecisionNote: input.note ?? null,
      reviewedAt: new Date(),
      status: nextStatus,
    },
  });
}
