import { describe, expect, it } from 'vitest';
import {
  buildScoringBullMqJobId,
  evaluateAnswerSheet,
} from '../services/scoring.service';
import {
  AnswerKeyQuestionConfig,
  createAnswerKeySchema,
  createObjectionSchema,
  reviseAnswerKeySchema,
} from '../validators/result.validator';

describe('Result Service Scoring & Validation Unit Tests', () => {
  const sampleQuestions: AnswerKeyQuestionConfig[] = [
    {
      questionId: 'Q1',
      correctOptions: ['A'],
      marksPerCorrect: 4,
      negativeMarksPerWrong: 1,
      marksPerUnattempted: 0,
      isDropped: false,
      droppedFullMarks: true,
    },
    {
      questionId: 'Q2',
      correctOptions: ['B', 'D'],
      marksPerCorrect: 4,
      negativeMarksPerWrong: 1,
      marksPerUnattempted: 0,
      isDropped: false,
      droppedFullMarks: true,
    },
    {
      questionId: 'Q3',
      correctOptions: ['C'],
      marksPerCorrect: 4,
      negativeMarksPerWrong: 1,
      marksPerUnattempted: 0,
      isDropped: true,
      droppedFullMarks: true,
    },
    {
      questionId: 'Q4',
      correctOptions: ['A'],
      marksPerCorrect: 4,
      negativeMarksPerWrong: 1,
      marksPerUnattempted: 0,
      isDropped: false,
      droppedFullMarks: true,
    },
  ];

  it('deterministically calculates raw score with positive, negative, unattempted, and dropped questions', () => {
    const sheetBuf = Buffer.from(
      JSON.stringify({
        responses: {
          Q1: 'A', // +4
          Q2: 'C', // -1 (wrong)
          Q3: 'Z', // dropped full marks +4
          Q4: '', // unattempted 0
        },
      }),
      'utf8'
    );

    const res = evaluateAnswerSheet(sampleQuestions, sheetBuf);
    expect(res.outcome).toBe('SCORED');
    if (res.outcome === 'SCORED') {
      expect(res.rawScore).toBe(7); // 4 - 1 + 4 + 0
      expect(res.maxScore).toBe(16);
      expect(res.correctCount).toBe(1);
      expect(res.incorrectCount).toBe(1);
      expect(res.unattemptedCount).toBe(1);
      expect(res.droppedCount).toBe(1);
    }
  });

  it('routes unreadable OMR payloads cleanly to MANUAL_REVIEW_REQUIRED', () => {
    const unreadableBuf = Buffer.from(
      JSON.stringify({
        unreadable: true,
        reason: 'Double-punched alignment markers on column 2',
      }),
      'utf8'
    );

    const res = evaluateAnswerSheet(sampleQuestions, unreadableBuf);
    expect(res.outcome).toBe('MANUAL_REVIEW_REQUIRED');
    if (res.outcome === 'MANUAL_REVIEW_REQUIRED') {
      expect(res.reason).toContain('Double-punched');
    }

    const binaryBuf = Buffer.from('%PDF-1.4\nbinary-scan', 'utf8');
    const binaryRes = evaluateAnswerSheet(sampleQuestions, binaryBuf);
    expect(binaryRes.outcome).toBe('MANUAL_REVIEW_REQUIRED');
  });

  it('validates answer keys, revisions, objections, and colon-free BullMQ jobIds', () => {
    expect(
      createAnswerKeySchema.safeParse({
        examId: '11111111-1111-4111-8111-111111111111',
        questions: [
          { questionId: 'Q1', correctOptions: ['A'], marksPerCorrect: 2 },
          { questionId: 'Q1', correctOptions: ['B'], marksPerCorrect: 2 },
        ],
      }).success
    ).toBe(false);

    expect(
      reviseAnswerKeySchema.safeParse({
        revisionNote: 'Drop Q3 per subject panel decision',
        questions: [{ questionId: 'Q3', isDropped: true, marksPerCorrect: 4 }],
      }).success
    ).toBe(true);

    expect(
      createObjectionSchema.safeParse({
        examId: '11111111-1111-4111-8111-111111111111',
        applicationId: '22222222-2222-4222-8222-222222222222',
        answerKeyVersionId: '33333333-3333-4333-8333-333333333333',
        questionId: 'Q2',
        claimedAnswer: 'C',
        rationale: 'Standard textbook formula yields option C',
      }).success
    ).toBe(true);

    const jobId = buildScoringBullMqJobId('e1', 'a1', 'k1', 1);
    expect(jobId).not.toContain(':');
    expect(jobId).toBe('score__e1__a1__akvk1__v1');
  });
});
