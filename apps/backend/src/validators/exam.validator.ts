import { ExamStatus } from '@prisma/client';
import { z } from 'zod';

function parseIsoDate(value: string): Date | null {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    return null;
  }
  return new Date(timestamp);
}

const dateField = (label: string) =>
  z
    .string(`${label} is required`)
    .trim()
    .min(1, `${label} is required`)
    .transform((value, ctx) => {
      const parsed = parseIsoDate(value);
      if (!parsed) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} must be a valid ISO date/datetime string`,
        });
        return z.NEVER;
      }
      return parsed;
    });

export const createExamSchema = z
  .strictObject({
    examCode: z
      .string('Exam code is required')
      .trim()
      .min(2, 'Exam code must be at least 2 characters')
      .max(50, 'Exam code must be at most 50 characters')
      .regex(
        /^[A-Za-z0-9_-]+$/,
        'Exam code may only contain letters, numbers, hyphens, and underscores'
      )
      .transform((value) => value.toUpperCase()),
    title: z
      .string('Title is required')
      .trim()
      .min(3, 'Title must be at least 3 characters')
      .max(200, 'Title must be at most 200 characters'),
    description: z
      .string()
      .trim()
      .max(5000, 'Description must be at most 5000 characters')
      .optional(),
    applicationStartDate: dateField('applicationStartDate'),
    applicationEndDate: dateField('applicationEndDate'),
    applicationFee: z
      .number('applicationFee must be a number')
      .finite('applicationFee must be a valid number')
      .min(0, 'applicationFee must be non-negative')
      .max(99999999.99, 'applicationFee exceeds maximum allowed amount'),
    status: z.nativeEnum(ExamStatus).optional(),
  })
  .refine((data) => data.applicationEndDate > data.applicationStartDate, {
    message: 'applicationEndDate must be later than applicationStartDate',
    path: ['applicationEndDate'],
  });

export type CreateExamInput = z.infer<typeof createExamSchema>;

export const examIdParamSchema = z.object({
  examId: z.string().uuid('Invalid examId'),
});
