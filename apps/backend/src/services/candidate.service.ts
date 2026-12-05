import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { SAFE_CANDIDATE_SELECT, SafeCandidate } from './auth.service';
import { UpdateCandidateProfileInput } from '../validators/candidate.validator';

/**
 * Thrown when the authenticated candidate record does not exist in PostgreSQL.
 */
export class CandidateNotFoundError extends Error {
  public readonly statusCode = 404;

  constructor(message = 'Candidate not found') {
    super(message);
    this.name = 'CandidateNotFoundError';
  }
}

/**
 * Updates only allowed profile fields (fullName, phone, dateOfBirth) for the
 * authenticated candidate ID, returning the safe profile without passwordHash.
 */
export async function updateCandidateProfile(
  candidateId: string,
  input: UpdateCandidateProfileInput
): Promise<SafeCandidate> {
  const updateData: Prisma.CandidateUpdateInput = {};

  if (input.fullName !== undefined) {
    updateData.fullName = input.fullName.trim();
  }
  if (input.phone !== undefined) {
    updateData.phone = input.phone.trim();
  }
  if (input.dateOfBirth !== undefined) {
    updateData.dateOfBirth = input.dateOfBirth;
  }

  try {
    return await prisma.candidate.update({
      where: { id: candidateId },
      data: updateData,
      select: SAFE_CANDIDATE_SELECT,
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      throw new CandidateNotFoundError();
    }
    throw error;
  }
}
