import { z } from 'zod';
import { AnswerSheetUploadStatus } from '../../generated/prisma';

const SHA256_REGEX = /^[0-9a-fA-F]{64}$/;

export const ALLOWED_ANSWER_SHEET_MIMES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/json',
] as const;

export const initiateUploadSchema = z.object({
  examId: z.string().uuid('examId must be a valid UUID'),
  applicationId: z.string().uuid('applicationId must be a valid UUID'),
  mimeType: z.enum(ALLOWED_ANSWER_SHEET_MIMES, {
    message: `mimeType must be one of: ${ALLOWED_ANSWER_SHEET_MIMES.join(', ')}`,
  }),
  totalChunks: z.number().int().min(1).max(1000),
  totalSizeBytes: z.number().int().min(1).max(100 * 1024 * 1024),
  expectedSha256: z
    .string()
    .regex(SHA256_REGEX, 'expectedSha256 must be a 64-character hex string')
    .transform((s) => s.toLowerCase()),
  idempotencyKey: z.string().trim().min(4).max(180).optional(),
});

export const uploadParamsSchema = z.object({
  uploadId: z.string().uuid('uploadId must be a valid UUID'),
});

export const chunkParamsSchema = z.object({
  uploadId: z.string().uuid('uploadId must be a valid UUID'),
  chunkIndex: z.coerce.number().int().min(0).max(999),
});

export const uploadChunkBodySchema = z.object({
  dataBase64: z.string().min(1, 'dataBase64 is required'),
  chunkSha256: z
    .string()
    .regex(SHA256_REGEX, 'chunkSha256 must be a 64-character hex string')
    .transform((s) => s.toLowerCase())
    .optional(),
});

export const listUploadsQuerySchema = z.object({
  examId: z.string().uuid().optional(),
  applicationId: z.string().uuid().optional(),
  status: z.nativeEnum(AnswerSheetUploadStatus).optional(),
});

export const quarantineReviewSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().trim().max(500).optional(),
});

export type InitiateUploadInput = z.infer<typeof initiateUploadSchema>;
export type UploadChunkBodyInput = z.infer<typeof uploadChunkBodySchema>;
export type ListUploadsQueryInput = z.infer<typeof listUploadsQuerySchema>;
export type QuarantineReviewInput = z.infer<typeof quarantineReviewSchema>;
