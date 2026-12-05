import http from 'http';
import { Socket } from 'net';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Prisma } from '@prisma/client';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { app } from '../app';
import { prisma } from '../config/prisma';
import { AUTH_COOKIE_NAME } from '../services/auth.service';

interface TestResponse {
  statusCode: number;
  headers: http.OutgoingHttpHeaders;
  body: any;
}

/**
 * Invokes the Express application in-memory with optional JSON body and Cookie header.
 * Exercises cors, express.json(), cookieParser(), routing, middleware, and controllers.
 */
function invokeApp(
  method: 'GET' | 'POST',
  path: string,
  options?: { body?: Record<string, unknown>; cookie?: string }
): Promise<TestResponse> {
  const socket = new Socket();
  const req = new http.IncomingMessage(socket);
  const headers: http.IncomingHttpHeaders = { host: 'localhost' };

  if (options?.cookie) {
    headers.cookie = options.cookie;
  }

  req.method = method;
  req.url = path;

  if (options?.body !== undefined) {
    const rawBody = JSON.stringify(options.body);
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(rawBody));
    req.headers = headers;
    req.push(rawBody);
    req.push(null);
  } else {
    req.headers = headers;
    req.push(null);
  }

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
        resolve({
          statusCode: res.statusCode,
          headers: res.getHeaders(),
          body: JSON.parse(raw),
        });
      } catch (err) {
        reject(err);
      }
      return res;
    }) as typeof res.end;

    app(req, res);
  });
}

function extractCookiePair(setCookieHeader: string | number | string[] | undefined): string {
  const firstCookie = Array.isArray(setCookieHeader)
    ? setCookieHeader[0]
    : String(setCookieHeader ?? '');
  return firstCookie.split(';')[0];
}

const TEST_JWT_SECRET = 'vitest-only-jwt-secret-at-least-32-chars';

describe('Auth API (mocked Prisma)', () => {
  let originalJwtSecret: string | undefined;

  beforeAll(() => {
    originalJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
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

  describe('POST /api/auth/register', () => {
    const validPayload = {
      fullName: '  Asha Verma  ',
      email: '  Asha.Verma@Example.COM  ',
      password: 'StrongPassword123',
      dateOfBirth: '2001-05-14',
      phone: '+91 9876543210',
    };

    it('registers a candidate, hashes password with bcrypt, normalizes email, and never returns passwordHash', async () => {
      vi.spyOn(prisma.candidate, 'findUnique').mockResolvedValueOnce(null);

      let storedData: Record<string, unknown> | undefined;
      const now = new Date('2026-12-05T15:00:00.000Z');

      const createSpy = vi.spyOn(prisma.candidate, 'create').mockImplementationOnce(((args: any) => {
        storedData = args.data;
        return Promise.resolve({
          id: '11111111-1111-4111-8111-111111111111',
          fullName: args.data.fullName,
          email: args.data.email,
          dateOfBirth: args.data.dateOfBirth,
          phone: args.data.phone,
          createdAt: now,
          updatedAt: now,
        }) as any;
      }) as any);

      const { statusCode, body } = await invokeApp('POST', '/api/auth/register', {
        body: validPayload,
      });

      expect(statusCode).toBe(201);
      expect(body.message).toBe('Candidate registered successfully');
      expect(body.candidate).toEqual({
        id: '11111111-1111-4111-8111-111111111111',
        fullName: 'Asha Verma',
        email: 'asha.verma@example.com',
        dateOfBirth: '2001-05-14T00:00:00.000Z',
        phone: '+91 9876543210',
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });

      expect(body.candidate).not.toHaveProperty('passwordHash');
      expect(body.candidate).not.toHaveProperty('password');
      expect(JSON.stringify(body)).not.toContain(validPayload.password);

      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(storedData?.email).toBe('asha.verma@example.com');
      expect(storedData?.passwordHash).not.toBe(validPayload.password);
      expect(String(storedData?.passwordHash)).toMatch(/^\$2[aby]\$12\$/);
      expect(await bcrypt.compare(validPayload.password, String(storedData?.passwordHash))).toBe(
        true
      );
    });

    it('returns HTTP 409 when email is already registered', async () => {
      vi.spyOn(prisma.candidate, 'findUnique').mockResolvedValueOnce({
        id: '11111111-1111-4111-8111-111111111111',
      } as any);
      const createSpy = vi.spyOn(prisma.candidate, 'create');

      const { statusCode, body } = await invokeApp('POST', '/api/auth/register', {
        body: validPayload,
      });

      expect(statusCode).toBe(409);
      expect(body.error).toBe('A candidate with this email already exists');
      expect(createSpy).not.toHaveBeenCalled();
    });

    it('returns HTTP 409 when database throws unique constraint P2002 on concurrent write', async () => {
      vi.spyOn(prisma.candidate, 'findUnique').mockResolvedValueOnce(null);
      vi.spyOn(prisma.candidate, 'create').mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: '6.19.3',
        })
      );

      const { statusCode, body } = await invokeApp('POST', '/api/auth/register', {
        body: validPayload,
      });

      expect(statusCode).toBe(409);
      expect(body.error).toBe('A candidate with this email already exists');
    });

    it('returns HTTP 400 for an invalid email', async () => {
      const findSpy = vi.spyOn(prisma.candidate, 'findUnique');

      const { statusCode, body } = await invokeApp('POST', '/api/auth/register', {
        body: { ...validPayload, email: 'not-an-email' },
      });

      expect(statusCode).toBe(400);
      expect(body.error).toBe('Validation failed');
      expect(body.details.email).toBeDefined();
      expect(findSpy).not.toHaveBeenCalled();
    });

    it('returns HTTP 400 for a weak password shorter than 8 characters', async () => {
      const findSpy = vi.spyOn(prisma.candidate, 'findUnique');

      const { statusCode, body } = await invokeApp('POST', '/api/auth/register', {
        body: { ...validPayload, password: 'short' },
      });

      expect(statusCode).toBe(400);
      expect(body.error).toBe('Validation failed');
      expect(body.details.password).toBeDefined();
      expect(findSpy).not.toHaveBeenCalled();
    });

    it('returns HTTP 400 for invalid dateOfBirth or phone', async () => {
      const { statusCode, body } = await invokeApp('POST', '/api/auth/register', {
        body: { ...validPayload, dateOfBirth: '2000-02-31', phone: 'abc' },
      });

      expect(statusCode).toBe(400);
      expect(body.error).toBe('Validation failed');
      expect(body.details.dateOfBirth).toBeDefined();
      expect(body.details.phone).toBeDefined();
    });

    it('returns safe HTTP 500 on unexpected database errors without leaking internals', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(prisma.candidate, 'findUnique').mockRejectedValueOnce(
        new Error('Connection terminated unexpectedly at pg_hba.conf')
      );

      const { statusCode, body } = await invokeApp('POST', '/api/auth/register', {
        body: validPayload,
      });

      expect(statusCode).toBe(500);
      expect(body).toEqual({ error: 'Internal server error' });
    });
  });

  describe('POST /api/auth/login & GET /api/auth/me', () => {
    const mockCandidateId = '22222222-2222-4222-8222-222222222222';
    const now = new Date('2026-12-05T15:10:00.000Z');
    const dob = new Date('2001-05-14T00:00:00.000Z');

    it('logs in with valid credentials, sets HttpOnly JWT cookie, and never returns passwordHash or JWT in JSON', async () => {
      const passwordHash = await bcrypt.hash('StrongPassword123', 10);

      const findSpy = vi.spyOn(prisma.candidate, 'findUnique').mockResolvedValueOnce({
        id: mockCandidateId,
        fullName: 'Asha Verma',
        email: 'asha.verma@example.com',
        passwordHash,
        dateOfBirth: dob,
        phone: '+91 9876543210',
        createdAt: now,
        updatedAt: now,
      });

      const { statusCode, headers, body } = await invokeApp('POST', '/api/auth/login', {
        body: {
          email: '  Asha.Verma@Example.COM  ',
          password: 'StrongPassword123',
        },
      });

      expect(statusCode).toBe(200);
      expect(findSpy).toHaveBeenCalledWith({
        where: { email: 'asha.verma@example.com' },
      });
      expect(body.message).toBe('Login successful');
      expect(body.candidate).toEqual({
        id: mockCandidateId,
        fullName: 'Asha Verma',
        email: 'asha.verma@example.com',
        dateOfBirth: dob.toISOString(),
        phone: '+91 9876543210',
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });

      // Never return passwordHash or JWT in JSON
      expect(body).not.toHaveProperty('token');
      expect(body).not.toHaveProperty('jwt');
      expect(body.candidate).not.toHaveProperty('passwordHash');

      // Verify HttpOnly cookie is set
      const setCookie = headers['set-cookie'];
      expect(setCookie).toBeDefined();
      const rawCookieHeader = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
      expect(rawCookieHeader).toContain(`${AUTH_COOKIE_NAME}=`);
      expect(rawCookieHeader).toContain('HttpOnly');
      expect(rawCookieHeader).toContain('SameSite=Lax');

      const cookiePair = extractCookiePair(setCookie);
      const tokenValue = cookiePair.replace(`${AUTH_COOKIE_NAME}=`, '');
      expect(JSON.stringify(body)).not.toContain(tokenValue);
    });

    it('returns HTTP 401 with generic error for incorrect password', async () => {
      const passwordHash = await bcrypt.hash('StrongPassword123', 10);

      vi.spyOn(prisma.candidate, 'findUnique').mockResolvedValueOnce({
        id: mockCandidateId,
        fullName: 'Asha Verma',
        email: 'asha.verma@example.com',
        passwordHash,
        dateOfBirth: dob,
        phone: '+91 9876543210',
        createdAt: now,
        updatedAt: now,
      });

      const { statusCode, headers, body } = await invokeApp('POST', '/api/auth/login', {
        body: {
          email: 'asha.verma@example.com',
          password: 'WrongPassword999',
        },
      });

      expect(statusCode).toBe(401);
      expect(body).toEqual({ error: 'Invalid email or password' });
      expect(headers['set-cookie']).toBeUndefined();
    });

    it('returns the same generic HTTP 401 error for unknown email', async () => {
      vi.spyOn(prisma.candidate, 'findUnique').mockResolvedValueOnce(null);

      const { statusCode, headers, body } = await invokeApp('POST', '/api/auth/login', {
        body: {
          email: 'unknown@example.com',
          password: 'StrongPassword123',
        },
      });

      expect(statusCode).toBe(401);
      expect(body).toEqual({ error: 'Invalid email or password' });
      expect(headers['set-cookie']).toBeUndefined();
    });

    it('returns HTTP 400 when login fields are missing', async () => {
      const findSpy = vi.spyOn(prisma.candidate, 'findUnique');

      const { statusCode, body } = await invokeApp('POST', '/api/auth/login', {
        body: { email: 'asha.verma@example.com' },
      });

      expect(statusCode).toBe(400);
      expect(body.error).toBe('Validation failed');
      expect(body.details.password).toBeDefined();
      expect(findSpy).not.toHaveBeenCalled();
    });

    it('returns HTTP 401 on GET /api/auth/me when auth cookie is missing', async () => {
      const { statusCode, body } = await invokeApp('GET', '/api/auth/me');

      expect(statusCode).toBe(401);
      expect(body).toEqual({ error: 'Authentication required' });
    });

    it('returns HTTP 401 on GET /api/auth/me when JWT cookie is invalid or expired', async () => {
      const invalidRes = await invokeApp('GET', '/api/auth/me', {
        cookie: `${AUTH_COOKIE_NAME}=not.a.valid.jwt`,
      });
      expect(invalidRes.statusCode).toBe(401);
      expect(invalidRes.body).toEqual({ error: 'Invalid or expired authentication token' });

      const expiredToken = jwt.sign({ sub: mockCandidateId }, TEST_JWT_SECRET, {
        expiresIn: -10,
      });
      const expiredRes = await invokeApp('GET', '/api/auth/me', {
        cookie: `${AUTH_COOKIE_NAME}=${expiredToken}`,
      });
      expect(expiredRes.statusCode).toBe(401);
      expect(expiredRes.body).toEqual({ error: 'Invalid or expired authentication token' });
    });

    it('returns authenticated safe profile on GET /api/auth/me using cookie from login', async () => {
      const passwordHash = await bcrypt.hash('StrongPassword123', 10);

      vi.spyOn(prisma.candidate, 'findUnique')
        .mockResolvedValueOnce({
          id: mockCandidateId,
          fullName: 'Asha Verma',
          email: 'asha.verma@example.com',
          passwordHash,
          dateOfBirth: dob,
          phone: '+91 9876543210',
          createdAt: now,
          updatedAt: now,
        })
        .mockResolvedValueOnce({
          id: mockCandidateId,
          fullName: 'Asha Verma',
          email: 'asha.verma@example.com',
          dateOfBirth: dob,
          phone: '+91 9876543210',
          createdAt: now,
          updatedAt: now,
        } as any);

      const loginRes = await invokeApp('POST', '/api/auth/login', {
        body: {
          email: 'asha.verma@example.com',
          password: 'StrongPassword123',
        },
      });
      const cookiePair = extractCookiePair(loginRes.headers['set-cookie']);

      const meRes = await invokeApp('GET', '/api/auth/me', {
        cookie: cookiePair,
      });

      expect(meRes.statusCode).toBe(200);
      expect(meRes.body.candidate).toEqual({
        id: mockCandidateId,
        fullName: 'Asha Verma',
        email: 'asha.verma@example.com',
        dateOfBirth: dob.toISOString(),
        phone: '+91 9876543210',
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
      expect(meRes.body.candidate).not.toHaveProperty('passwordHash');
      expect(meRes.body).not.toHaveProperty('token');
    });
  });

  describe('POST /api/auth/logout', () => {
    it('clears the HttpOnly authentication cookie and is safe to call repeatedly', async () => {
      const firstLogout = await invokeApp('POST', '/api/auth/logout', {
        cookie: `${AUTH_COOKIE_NAME}=some.jwt.token`,
      });

      expect(firstLogout.statusCode).toBe(200);
      expect(firstLogout.body).toEqual({ message: 'Logged out successfully' });

      const setCookie = firstLogout.headers['set-cookie'];
      const rawCookie = Array.isArray(setCookie) ? setCookie[0] : String(setCookie ?? '');
      expect(rawCookie).toContain(`${AUTH_COOKIE_NAME}=;`);
      expect(rawCookie).toContain('HttpOnly');
      expect(rawCookie).toContain('Path=/');
      expect(rawCookie).toContain('SameSite=Lax');

      // Calling logout again without any cookie remains safe and idempotent
      const secondLogout = await invokeApp('POST', '/api/auth/logout');
      expect(secondLogout.statusCode).toBe(200);
      expect(secondLogout.body).toEqual({ message: 'Logged out successfully' });
    });
  });
});
