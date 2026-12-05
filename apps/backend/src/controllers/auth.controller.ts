import { Request, Response } from 'express';
import {
  AUTH_COOKIE_NAME,
  DuplicateEmailError,
  getAuthCookieOptions,
  getCandidateProfileById,
  getClearAuthCookieOptions,
  InvalidCredentialsError,
  loginCandidate,
  registerCandidate,
} from '../services/auth.service';
import { loginCandidateSchema, registerCandidateSchema } from '../validators/auth.validator';

/**
 * POST /api/auth/register
 * Validates input, delegates registration to the auth service, and returns safe JSON responses.
 */
export async function registerController(req: Request, res: Response): Promise<void> {
  const parsed = registerCandidateSchema.safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const candidate = await registerCandidate(parsed.data);
    res.status(201).json({
      message: 'Candidate registered successfully',
      candidate,
    });
  } catch (error) {
    if (error instanceof DuplicateEmailError) {
      res.status(409).json({ error: error.message });
      return;
    }

    console.error('[auth] Unexpected error during candidate registration:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * POST /api/auth/login
 * Authenticates candidate credentials, sets an HttpOnly JWT cookie,
 * and returns the safe candidate profile (never returning passwordHash or JWT in JSON).
 */
export async function loginController(req: Request, res: Response): Promise<void> {
  const parsed = loginCandidateSchema.safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const { token, candidate } = await loginCandidate(parsed.data);
    res.cookie(AUTH_COOKIE_NAME, token, getAuthCookieOptions());
    res.status(200).json({
      message: 'Login successful',
      candidate,
    });
  } catch (error) {
    if (error instanceof InvalidCredentialsError) {
      res.status(401).json({ error: error.message });
      return;
    }

    console.error('[auth] Unexpected error during candidate login:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /api/auth/me
 * Returns the authenticated candidate's safe profile based on the verified JWT cookie.
 */
export async function meController(req: Request, res: Response): Promise<void> {
  if (!req.candidateId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const candidate = await getCandidateProfileById(req.candidateId);
    if (!candidate) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    res.status(200).json({ candidate });
  } catch (error) {
    console.error('[auth] Unexpected error fetching candidate profile:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * POST /api/auth/logout
 * Clears the HttpOnly authentication cookie safely and idempotently.
 */
export function logoutController(_req: Request, res: Response): void {
  res.clearCookie(AUTH_COOKIE_NAME, getClearAuthCookieOptions());
  res.status(200).json({ message: 'Logged out successfully' });
}
