import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { getAdminApiKey, getJwtSecret } from '../config/env';
import { AUTH_COOKIE_NAME } from '../services/auth.service';

declare global {
  namespace Express {
    interface Request {
      candidateId?: string;
    }
  }
}

/**
 * Verifies the JWT stored in the HttpOnly authentication cookie and attaches
 * `req.candidateId` for downstream protected route handlers.
 */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = req.cookies?.[AUTH_COOKIE_NAME];

  if (typeof token !== 'string' || token.trim().length === 0) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret()) as JwtPayload;
    if (!decoded || typeof decoded.sub !== 'string' || decoded.sub.length === 0) {
      res.status(401).json({ error: 'Invalid authentication token' });
      return;
    }

    req.candidateId = decoded.sub;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication token' });
  }
}

/**
 * Protects admin-only endpoints (such as exam creation) using a timing-safe
 * comparison against ADMIN_API_KEY. Ordinary candidates without valid admin
 * authorization are rejected with HTTP 403/401.
 */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const configuredKey = getAdminApiKey();
  if (!configuredKey) {
    res.status(503).json({ error: 'Admin authorization is not configured' });
    return;
  }

  const providedHeader = req.headers['x-admin-api-key'];
  const providedKey = typeof providedHeader === 'string' ? providedHeader.trim() : '';

  if (!providedKey) {
    // Authenticated candidates without admin privileges receive 403 Forbidden
    if (req.cookies?.[AUTH_COOKIE_NAME]) {
      res.status(403).json({ error: 'Forbidden: admin access required' });
      return;
    }
    res.status(401).json({ error: 'Admin authentication required' });
    return;
  }

  const expectedBuf = Buffer.from(configuredKey, 'utf8');
  const providedBuf = Buffer.from(providedKey, 'utf8');

  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    res.status(403).json({ error: 'Forbidden: invalid admin credentials' });
    return;
  }

  next();
}
