import { z } from 'zod';

// Strict object: only examId is accepted; candidateId, status, or applicationNumber
// can never be supplied by the client.
export const createApplicationSchema = z.strictObject({
  examId: z.string('examId is required').uuid('examId must be a valid UUID'),
});

export type CreateApplicationInput = z.infer<typeof createApplicationSchema>;

export const applicationIdParamSchema = z.object({
  id: z.string().uuid('Invalid application ID'),
});
