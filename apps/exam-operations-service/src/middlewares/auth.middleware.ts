import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { getAdminApiKey } from '../config/env';

const AUTH_COOKIE_NAME = 'parikshahub_token';

/**
 * Protects admin-only Exam Operations endpoints using a timing-safe comparison
 * against ADMIN_API_KEY, matching the Application Service security contract.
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
