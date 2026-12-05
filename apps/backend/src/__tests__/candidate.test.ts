import http from 'http';
import { Socket } from 'net';
import jwt from 'jsonwebtoken';
import { Prisma } from '@prisma/client';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { app } from '../app';
import { prisma } from '../config/prisma';
import { AUTH_COOKIE_NAME } from '../services/auth.service';

interface TestResponse {
  statusCode: number;
  body: any;
}

function patchJson(
  path: string,
  payload: Record<string, unknown>,
  cookie?: string
): Promise<TestResponse> {
  const socket = new Socket();
  const req = new http.IncomingMessage(socket);
  const rawBody = JSON.stringify(payload);
  const headers: http.IncomingHttpHeaders = {
    host: 'localhost',
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(rawBody)),
  };

  if (cookie) {
    headers.cookie = cookie;
  }

  req.method = 'PATCH';
  req.url = path;
  req.headers = headers;
  req.push(rawBody);
  req.push(null);

  const res = new http.ServerResponse(req);
  const chunks: Buffer[] = [];

  res.write = ((chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return true;
  }) as typeof res.write;

  return new Promise((resolve, reject) => {
    res.end = ((chunk?: Buffer | string) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({ statusCode: res.statusCode, body: JSON.parse(raw) });
      } catch (err) {
        reject(err);
      }
      return res;
    }) as typeof res.end;

    app(req, res);
  });
}

const TEST_JWT_SECRET = 'vitest-only-jwt-secret-at-least-32-chars';
const AUTH_CANDIDATE_ID = '33333333-3333-4333-8333-333333333333';

describe('PATCH /api/candidates/me (mocked Prisma)', () => {
  let originalJwtSecret: string | undefined;
  let validAuthCookie: string;

  beforeAll(() => {
    originalJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    const token = jwt.sign({ sub: AUTH_CANDIDATE_ID, email: 'asha@example.com' }, TEST_JWT_SECRET, {
      expiresIn: '1h',
    });
    validAuthCookie = `${AUTH_COOKIE_NAME}=${token}`;
  });

  afterAll(() => {
    if (originalJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalJwtSecret;
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('updates allowed fields for the authenticated candidate and never returns passwordHash', async () => {
    const updatedAt = new Date('2026-12-05T15:20:00.000Z');
    const createdAt = new Date('2026-12-01T10:00:00.000Z');
    const updatedDob = new Date('2000-08-21T00:00:00.000Z');

    const updateSpy = vi.spyOn(prisma.candidate, 'update').mockResolvedValueOnce({
      id: AUTH_CANDIDATE_ID,
      fullName: 'Asha Sharma',
      email: 'asha@example.com',
      dateOfBirth: updatedDob,
      phone: '+91 9988776655',
      createdAt,
      updatedAt,
    } as any);

    const { statusCode, body } = await patchJson(
      '/api/candidates/me',
      {
        fullName: '  Asha Sharma  ',
        phone: ' +91 9988776655 ',
        dateOfBirth: '2000-08-21',
      },
      validAuthCookie
    );

    expect(statusCode).toBe(200);
    expect(body.message).toBe('Profile updated successfully');
    expect(body.candidate).toEqual({
      id: AUTH_CANDIDATE_ID,
      fullName: 'Asha Sharma',
      email: 'asha@example.com',
      dateOfBirth: updatedDob.toISOString(),
      phone: '+91 9988776655',
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    });
    expect(body.candidate).not.toHaveProperty('passwordHash');

    expect(updateSpy).toHaveBeenCalledWith({
      where: { id: AUTH_CANDIDATE_ID },
      data: {
        fullName: 'Asha Sharma',
        phone: '+91 9988776655',
        dateOfBirth: updatedDob,
      },
      select: expect.objectContaining({
        id: true,
        fullName: true,
        email: true,
        dateOfBirth: true,
        phone: true,
      }),
    });
  });

  it('supports partial update of a single allowed field', async () => {
    const now = new Date('2026-12-05T15:25:00.000Z');
    const updateSpy = vi.spyOn(prisma.candidate, 'update').mockResolvedValueOnce({
      id: AUTH_CANDIDATE_ID,
      fullName: 'Asha Verma',
      email: 'asha@example.com',
      dateOfBirth: new Date('2001-05-14T00:00:00.000Z'),
      phone: '9876543211',
      createdAt: now,
      updatedAt: now,
    } as any);

    const { statusCode, body } = await patchJson(
      '/api/candidates/me',
      { phone: '9876543211' },
      validAuthCookie
    );

    expect(statusCode).toBe(200);
    expect(body.candidate.phone).toBe('9876543211');
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: AUTH_CANDIDATE_ID },
        data: { phone: '9876543211' },
      })
    );
  });

  it('returns HTTP 401 when request is unauthenticated or token is invalid', async () => {
    const updateSpy = vi.spyOn(prisma.candidate, 'update');

    const missingRes = await patchJson('/api/candidates/me', { fullName: 'Asha Sharma' });
    expect(missingRes.statusCode).toBe(401);
    expect(missingRes.body).toEqual({ error: 'Authentication required' });

    const invalidRes = await patchJson(
      '/api/candidates/me',
      { fullName: 'Asha Sharma' },
      `${AUTH_COOKIE_NAME}=bad.jwt.token`
    );
    expect(invalidRes.statusCode).toBe(401);
    expect(invalidRes.body).toEqual({ error: 'Invalid or expired authentication token' });
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('returns HTTP 400 for an invalid phone number', async () => {
    const updateSpy = vi.spyOn(prisma.candidate, 'update');

    const { statusCode, body } = await patchJson(
      '/api/candidates/me',
      { phone: 'invalid-phone' },
      validAuthCookie
    );

    expect(statusCode).toBe(400);
    expect(body.error).toBe('Validation failed');
    expect(body.details.phone).toBeDefined();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('returns HTTP 400 for an invalid or future dateOfBirth', async () => {
    const updateSpy = vi.spyOn(prisma.candidate, 'update');

    const invalidCalendar = await patchJson(
      '/api/candidates/me',
      { dateOfBirth: '2000-02-31' },
      validAuthCookie
    );
    expect(invalidCalendar.statusCode).toBe(400);
    expect(invalidCalendar.body.details.dateOfBirth).toBeDefined();

    const futureDate = await patchJson(
      '/api/candidates/me',
      { dateOfBirth: '2099-01-01' },
      validAuthCookie
    );
    expect(futureDate.statusCode).toBe(400);
    expect(futureDate.body.details.dateOfBirth).toBeDefined();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('returns HTTP 400 when request body is empty', async () => {
    const updateSpy = vi.spyOn(prisma.candidate, 'update');

    const { statusCode, body } = await patchJson('/api/candidates/me', {}, validAuthCookie);

    expect(statusCode).toBe(400);
    expect(body.error).toBe('Validation failed');
    expect(body.details._errors).toBeDefined();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('rejects attempts to update restricted fields (id, email, passwordHash, candidateId)', async () => {
    const updateSpy = vi.spyOn(prisma.candidate, 'update');

    for (const restrictedPayload of [
      { email: 'attacker@example.com' },
      { id: '99999999-9999-4999-8999-999999999999' },
      { passwordHash: '$2b$12$fakehash' },
      { fullName: 'Asha Sharma', email: 'attacker@example.com' },
      { fullName: 'Asha Sharma', candidateId: '99999999-9999-4999-8999-999999999999' },
    ]) {
      const { statusCode, body } = await patchJson(
        '/api/candidates/me',
        restrictedPayload,
        validAuthCookie
      );
      expect(statusCode).toBe(400);
      expect(body.error).toBe('Validation failed');
    }

    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('returns HTTP 404 when authenticated candidate record is missing in database', async () => {
    vi.spyOn(prisma.candidate, 'update').mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Record not found', {
        code: 'P2025',
        clientVersion: '6.19.3',
      })
    );

    const { statusCode, body } = await patchJson(
      '/api/candidates/me',
      { fullName: 'Asha Sharma' },
      validAuthCookie
    );

    expect(statusCode).toBe(404);
    expect(body).toEqual({ error: 'Candidate not found' });
  });

  it('returns safe HTTP 500 on unexpected database errors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(prisma.candidate, 'update').mockRejectedValueOnce(new Error('DB connection lost'));

    const { statusCode, body } = await patchJson(
      '/api/candidates/me',
      { fullName: 'Asha Sharma' },
      validAuthCookie
    );

    expect(statusCode).toBe(500);
    expect(body).toEqual({ error: 'Internal server error' });
  });
});
