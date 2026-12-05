import { Request, Response } from 'express';
import { CandidateNotFoundError, updateCandidateProfile } from '../services/candidate.service';
import { updateCandidateProfileSchema } from '../validators/candidate.validator';

/**
 * PATCH /api/candidates/me
 * Updates allowed profile fields for the currently authenticated candidate.
 */
export async function updateMyProfileController(req: Request, res: Response): Promise<void> {
  if (!req.candidateId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const parsed = updateCandidateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    const flattened = parsed.error.flatten();
    res.status(400).json({
      error: 'Validation failed',
      details: {
        ...flattened.fieldErrors,
        ...(flattened.formErrors.length > 0 ? { _errors: flattened.formErrors } : {}),
      },
    });
    return;
  }

  try {
    const candidate = await updateCandidateProfile(req.candidateId, parsed.data);
    res.status(200).json({
      message: 'Profile updated successfully',
      candidate,
    });
  } catch (error) {
    if (error instanceof CandidateNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }

    console.error('[candidate] Unexpected error updating profile:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}
