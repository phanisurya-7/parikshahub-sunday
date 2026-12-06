import { z } from 'zod';
import { ObjectionStatus, ScoringJobStatus, ScoringOutcomeStatus } from '../../generated/prisma';

export const answerKeyQuestionSchema = z.object({
  questionId: z.string().trim().min(1).max(80),
  correctOptions: z.array(z.string().trim().min(1).max(40)).default([]),
  marksPerCorrect: z.number().positive('marksPerCorrect must be > 0').max(100),
  negativeMarksPerWrong: z.number().min(0, 'negativeMarksPerWrong must be >= 0').max(100).default(0),
  marksPerUnattempted: z.number().min(-100).max(100).default(0),
  isDropped: z.boolean().default(false),
  droppedFullMarks: z.boolean().default(true),
});

export type AnswerKeyQuestionConfig = z.infer<typeof answerKeyQuestionSchema>;

function hasUniqueQuestionIds(questions: AnswerKeyQuestionConfig[]): boolean {
  const seen = new Set<string>();
  for (const q of questions) {
    if (seen.has(q.questionId)) {
      return false;
    }
    seen.add(q.questionId);
  }
  return true;
}

function hasValidCorrectOptionsWhenNotDropped(questions: AnswerKeyQuestionConfig[]): boolean {
  return questions.every((q) => q.isDropped || q.correctOptions.length > 0);
}

export const createAnswerKeySchema = z
  .object({
    examId: z.string().uuid('examId must be a valid UUID'),
    isFinal: z.boolean().default(false),
    revisionNote: z.string().trim().max(500).optional(),
    questions: z.array(answerKeyQuestionSchema).min(1, 'At least one question is required'),
  })
  .refine((data) => hasUniqueQuestionIds(data.questions), {
    message: 'Duplicate questionId values are not allowed in an answer key',
    path: ['questions'],
  })
  .refine((data) => hasValidCorrectOptionsWhenNotDropped(data.questions), {
    message: 'Non-dropped questions must specify at least one correctOption',
    path: ['questions'],
  });

export const reviseAnswerKeySchema = z
  .object({
    isFinal: z.boolean().optional(),
    revisionNote: z.string().trim().min(3, 'revisionNote must be at least 3 characters').max(500),
    triggerRescoring: z.boolean().default(true),
    questions: z.array(answerKeyQuestionSchema).min(1, 'At least one question is required'),
  })
  .refine((data) => hasUniqueQuestionIds(data.questions), {
    message: 'Duplicate questionId values are not allowed in an answer key',
    path: ['questions'],
  })
  .refine((data) => hasValidCorrectOptionsWhenNotDropped(data.questions), {
    message: 'Non-dropped questions must specify at least one correctOption',
    path: ['questions'],
  });

export const rescoreExamSchema = z.object({
  examId: z.string().uuid('examId must be a valid UUID'),
  answerKeyVersionId: z.string().uuid().optional(),
  applicationIds: z.array(z.string().uuid()).min(1).max(500).optional(),
  reason: z.string().trim().min(3).max(200).default('MANUAL_RESCORE'),
  forceNewScoringRun: z.boolean().default(true),
});

export const uuidParamSchema = z.object({
  id: z.string().uuid('id must be a valid UUID'),
});

export const applicationIdParamSchema = z.object({
  applicationId: z.string().uuid('applicationId must be a valid UUID'),
});

export const listAnswerKeysQuerySchema = z.object({
  examId: z.string().uuid().optional(),
});

export const listScoresAdminQuerySchema = z.object({
  examId: z.string().uuid().optional(),
  status: z.nativeEnum(ScoringOutcomeStatus).optional(),
  onlyCurrent: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
});

export const listScoringJobsQuerySchema = z.object({
  examId: z.string().uuid().optional(),
  applicationId: z.string().uuid().optional(),
  status: z.nativeEnum(ScoringJobStatus).optional(),
});

export const createObjectionSchema = z.object({
  examId: z.string().uuid('examId must be a valid UUID'),
  applicationId: z.string().uuid('applicationId must be a valid UUID'),
  answerKeyVersionId: z.string().uuid('answerKeyVersionId must be a valid UUID'),
  questionId: z.string().trim().min(1).max(80),
  claimedAnswer: z.string().trim().min(1).max(120),
  rationale: z.string().trim().min(5).max(2000),
  attachmentBase64: z.string().min(1).optional(),
  attachmentMimeType: z
    .enum(['application/pdf', 'image/png', 'image/jpeg', 'text/plain'])
    .optional(),
  feeAmountInPaise: z.number().int().min(0).max(500_000).default(50_000),
});

export const payObjectionSchema = z.object({
  idempotencyKey: z.string().trim().min(4).max(180).optional(),
});

export const reviewObjectionSchema = z.object({
  decision: z.enum(['UNDER_REVIEW', 'ACCEPTED', 'REJECTED']),
  resolutionNote: z.string().trim().min(3).max(1000),
  refundOnAccept: z.boolean().default(true),
  refundIdempotencyKey: z.string().trim().min(4).max(180).optional(),
});

export const listObjectionsQuerySchema = z.object({
  examId: z.string().uuid().optional(),
  status: z.nativeEnum(ObjectionStatus).optional(),
});

export const examIdParamSchema = z.object({
  examId: z.string().uuid('examId must be a valid UUID'),
});

export const configurePublicationSchema = z.object({
  examId: z.string().uuid('examId must be a valid UUID'),
  releaseAt: z.string().datetime({ message: 'releaseAt must be a valid ISO-8601 datetime' }),
  expectedScoringVersion: z.string().trim().min(1).max(40).default('v1'),
  expectedNormalizationVersion: z.string().trim().min(1).max(40).default('v1'),
  normalizationEnabled: z.boolean().default(false),
  tieBreakerRule: z
    .string()
    .trim()
    .min(5)
    .max(160)
    .default('NORM_DESC_RAW_DESC_CORRECT_DESC_INCORRECT_ASC_APPNUM_ASC'),
});

export const publishResultsSchema = z.object({
  examId: z.string().uuid('examId must be a valid UUID'),
  answerKeyVersionId: z.string().uuid().optional(),
  scoringAlgorithmVersion: z.string().trim().min(1).max(40).default('v1'),
  normalizationVersion: z.string().trim().min(1).max(40).default('v1'),
  normalizationEnabled: z.boolean().optional(),
  releaseAt: z.string().datetime().optional(),
  idempotencyKey: z.string().trim().min(4).max(180).optional(),
});

export const correctPublicationSchema = z.object({
  correctionReason: z.string().trim().min(5, 'correctionReason is required').max(1000),
  answerKeyVersionId: z.string().uuid().optional(),
  scoringAlgorithmVersion: z.string().trim().min(1).max(40).default('v1'),
  normalizationVersion: z.string().trim().min(1).max(40).default('v1'),
  normalizationEnabled: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(4).max(180).optional(),
});

export const rebuildProjectionsSchema = z.object({
  examId: z.string().uuid().optional(),
});

export const meritListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
});
