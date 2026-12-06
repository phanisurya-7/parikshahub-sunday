import { describe, expect, it } from 'vitest';
import {
  computeNormalizedScore,
  RankableCandidateScore,
  rankMeritCandidates,
} from '../services/publication.service';
import {
  configurePublicationSchema,
  correctPublicationSchema,
  publishResultsSchema,
} from '../validators/result.validator';

describe('Result Publication Ranking, Normalization & Validators Unit Tests', () => {
  it('computes normalized percentage scores deterministically', () => {
    expect(computeNormalizedScore(15, 20, false)).toBe(15);
    expect(computeNormalizedScore(15, 20, true)).toBe(75);
    expect(computeNormalizedScore(1, 3, true)).toBe(33.3333);
    expect(computeNormalizedScore(0, 0, true)).toBe(0);
  });

  it('ranks candidates deterministically using normalized score, raw score, correct count, incorrect count, and applicationNumber tie-breaker', () => {
    const base = {
      examId: 'e1',
      candidateId: 'c',
      candidateName: 'Test',
      candidateEmail: null,
      candidatePhone: null,
      answerSheetRefId: 's1',
      answerSheetS3Key: 'k',
      answerSheetChecksum: 'chk',
      answerKeyVersionId: 'ak1',
      answerKeyVersion: 1,
      candidateScoreId: 'cs',
      maxScore: 20,
      unattemptedCount: 0,
      droppedCount: 0,
    };

    const candidates: RankableCandidateScore[] = [
      {
        ...base,
        applicationId: 'id-b',
        applicationNumber: 'APP-2026-0002',
        rollNumber: 'R-2',
        rawScore: 16,
        normalizedScore: 80,
        correctCount: 4,
        incorrectCount: 0,
      },
      {
        ...base,
        applicationId: 'id-a',
        applicationNumber: 'APP-2026-0001',
        rollNumber: 'R-1',
        rawScore: 16,
        normalizedScore: 80,
        correctCount: 4,
        incorrectCount: 0,
      },
      {
        ...base,
        applicationId: 'id-c',
        applicationNumber: 'APP-2026-0003',
        rollNumber: 'R-3',
        rawScore: 16,
        normalizedScore: 80,
        correctCount: 5, // higher correct count breaks tie cleanly above id-a and id-b
        incorrectCount: 4,
      },
      {
        ...base,
        applicationId: 'id-top',
        applicationNumber: 'APP-2026-0009',
        rollNumber: 'R-9',
        rawScore: 19,
        normalizedScore: 95,
        correctCount: 5,
        incorrectCount: 1,
      },
    ];

    const ranked = rankMeritCandidates(candidates);
    expect(ranked.map((r) => [r.rank, r.applicationNumber])).toEqual([
      [1, 'APP-2026-0009'],
      [2, 'APP-2026-0003'],
      [3, 'APP-2026-0001'],
      [4, 'APP-2026-0002'],
    ]);
  });

  it('validates publication configuration, publish, and correction schemas', () => {
    expect(
      configurePublicationSchema.safeParse({
        examId: '11111111-1111-4111-8111-111111111111',
        releaseAt: '2026-12-10T10:00:00.000Z',
        normalizationEnabled: true,
      }).success
    ).toBe(true);

    expect(
      publishResultsSchema.safeParse({
        examId: '11111111-1111-4111-8111-111111111111',
      }).success
    ).toBe(true);

    expect(
      correctPublicationSchema.safeParse({
        correctionReason: 'Updated Q3 marks after board panel review',
      }).success
    ).toBe(true);

    expect(
      correctPublicationSchema.safeParse({
        correctionReason: 'ab', // too short
      }).success
    ).toBe(false);
  });
});
