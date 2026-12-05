import { z } from 'zod';

const allocationCandidateItemSchema = z.strictObject({
  applicationId: z
    .string('applicationId is required')
    .uuid('applicationId must be a valid UUID'),
  candidateId: z
    .string('candidateId is required')
    .uuid('candidateId must be a valid UUID'),
});

export const runAllocationsSchema = z
  .strictObject({
    examId: z.string('examId is required').uuid('examId must be a valid UUID'),
    allocations: z
      .array(allocationCandidateItemSchema, 'allocations array is required')
      .min(1, 'allocations must contain at least 1 application')
      .max(5000, 'allocations batch cannot exceed 5000 applications'),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    data.allocations.forEach((item, index) => {
      if (seen.has(item.applicationId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate applicationId "${item.applicationId}" in allocations payload`,
          path: ['allocations', index, 'applicationId'],
        });
      }
      seen.add(item.applicationId);
    });
  });

export type RunAllocationsInput = z.infer<typeof runAllocationsSchema>;
