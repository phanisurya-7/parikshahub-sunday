import { AdmitCardJobStatus } from '../../generated/prisma';
import { z } from 'zod';

export const bulkAdmitCardSchema = z.strictObject({
  examId: z.string('examId is required').uuid('examId must be a valid UUID'),
});

export const regenerateAdmitCardSchema = z.strictObject({
  examId: z.string('examId is required').uuid('examId must be a valid UUID'),
  applicationId: z.string('applicationId is required').uuid('applicationId must be a valid UUID'),
  reason: z.string().trim().min(3, 'reason must be at least 3 characters').max(300).optional(),
});

export const listAdmitCardJobsQuerySchema = z.strictObject({
  examId: z.string().uuid('Invalid examId').optional(),
  applicationId: z.string().uuid('Invalid applicationId').optional(),
  status: z.nativeEnum(AdmitCardJobStatus).optional(),
});

export const applicationIdParamSchema = z.object({
  applicationId: z.string().uuid('Invalid applicationId'),
});
