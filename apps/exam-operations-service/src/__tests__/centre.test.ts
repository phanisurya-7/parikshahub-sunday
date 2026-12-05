import http from 'http';
import { Socket } from 'net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma';
import { app } from '../app';
import { prisma } from '../config/prisma';

function invokeApp(
  method: 'GET' | 'POST',
  path: string,
  options?: {
    body?: Record<string, unknown>;
    cookie?: string;
    headers?: Record<string, string>;
  }
): Promise<{ statusCode: number; body: any }> {
  const socket = new Socket();
  const req = new http.IncomingMessage(socket);
  const headers: http.IncomingHttpHeaders = {
    host: 'localhost',
    ...(options?.headers ?? {}),
  };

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
        resolve({
          statusCode: res.statusCode,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
      } catch (err) {
        reject(err);
      }
      return res;
    }) as typeof res.end;

    app(req, res);
  });
}

const TEST_ADMIN_KEY = 'vitest-exam-ops-admin-key-32-chars';

describe('Exam Centre Management APIs (/api/ops/centres, mocked Prisma)', () => {
  let originalAdminKey: string | undefined;

  beforeAll(() => {
    originalAdminKey = process.env.ADMIN_API_KEY;
    process.env.ADMIN_API_KEY = TEST_ADMIN_KEY;
  });

  afterAll(() => {
    if (originalAdminKey === undefined) {
      delete process.env.ADMIN_API_KEY;
    } else {
      process.env.ADMIN_API_KEY = originalAdminKey;
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('allows authorized admin to create an examination centre and normalizes centreCode', async () => {
    const now = new Date('2026-12-06T00:00:00.000Z');
    const createSpy = vi.spyOn(prisma.examCentre, 'create').mockResolvedValueOnce({
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      centreCode: 'DEL-01',
      name: 'Govt Senior Secondary School Civil Lines',
      address: '14 Mall Road, Civil Lines',
      district: 'North Delhi',
      totalCapacity: 300,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });

    const { statusCode, body } = await invokeApp('POST', '/api/ops/centres', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        centreCode: 'del-01',
        name: 'Govt Senior Secondary School Civil Lines',
        address: '14 Mall Road, Civil Lines',
        district: 'North Delhi',
        totalCapacity: 300,
      },
    });

    expect(statusCode).toBe(201);
    expect(body.message).toBe('Exam centre created successfully');
    expect(body.centre.centreCode).toBe('DEL-01');
    expect(body.centre.totalCapacity).toBe(300);
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects unauthenticated, candidate-cookie, and invalid admin-key callers', async () => {
    const createSpy = vi.spyOn(prisma.examCentre, 'create');

    const missing = await invokeApp('POST', '/api/ops/centres', {
      body: {
        centreCode: 'DEL-02',
        name: 'Centre Two',
        address: '20 Link Road',
        district: 'South Delhi',
        totalCapacity: 200,
      },
    });
    expect(missing.statusCode).toBe(401);

    const candidateCookie = await invokeApp('POST', '/api/ops/centres', {
      cookie: 'parikshahub_token=some-candidate-jwt',
      body: {
        centreCode: 'DEL-02',
        name: 'Centre Two',
        address: '20 Link Road',
        district: 'South Delhi',
        totalCapacity: 200,
      },
    });
    expect(candidateCookie.statusCode).toBe(403);

    const wrongKey = await invokeApp('POST', '/api/ops/centres', {
      headers: { 'x-admin-api-key': 'wrong-admin-key' },
      body: {
        centreCode: 'DEL-02',
        name: 'Centre Two',
        address: '20 Link Road',
        district: 'South Delhi',
        totalCapacity: 200,
      },
    });
    expect(wrongKey.statusCode).toBe(403);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('returns 409 Conflict when Prisma raises unique constraint error P2002 for duplicate centreCode', async () => {
    vi.spyOn(prisma.examCentre, 'create').mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '6.19.3',
      })
    );

    const { statusCode, body } = await invokeApp('POST', '/api/ops/centres', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        centreCode: 'DEL-01',
        name: 'Duplicate Centre',
        address: '14 Mall Road, Civil Lines',
        district: 'North Delhi',
        totalCapacity: 250,
      },
    });

    expect(statusCode).toBe(409);
    expect(body.error).toContain('centreCode already exists');
  });

  it('rejects missing fields and non-positive or non-integer totalCapacity with 400', async () => {
    const createSpy = vi.spyOn(prisma.examCentre, 'create');

    const missingFields = await invokeApp('POST', '/api/ops/centres', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        centreCode: 'DEL-03',
      },
    });
    expect(missingFields.statusCode).toBe(400);
    expect(missingFields.body.error).toBe('Validation failed');
    expect(missingFields.body.details.name).toBeDefined();
    expect(missingFields.body.details.address).toBeDefined();
    expect(missingFields.body.details.district).toBeDefined();
    expect(missingFields.body.details.totalCapacity).toBeDefined();

    for (const badCapacity of [0, -10, 12.5]) {
      const res = await invokeApp('POST', '/api/ops/centres', {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
        body: {
          centreCode: 'DEL-04',
          name: 'Invalid Capacity Centre',
          address: '99 Test Road',
          district: 'East Delhi',
          totalCapacity: badCapacity,
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.body.details.totalCapacity).toBeDefined();
    }

    expect(createSpy).not.toHaveBeenCalled();
  });

  it('never leaks internal database errors on unexpected Prisma failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(prisma.examCentre, 'create').mockRejectedValueOnce(
      new Error('postgresql://parikshahub:secret@postgres:5432/exam_ops_db connection failed')
    );

    const { statusCode, body } = await invokeApp('POST', '/api/ops/centres', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        centreCode: 'DEL-05',
        name: 'Safe Error Centre',
        address: '50 Station Road',
        district: 'West Delhi',
        totalCapacity: 150,
      },
    });

    expect(statusCode).toBe(500);
    expect(body).toEqual({ error: 'Internal server error' });
    expect(errorSpy).toHaveBeenCalled();
  });

  it('lists centres and supports optional district and isActive query filters', async () => {
    const findManySpy = vi.spyOn(prisma.examCentre, 'findMany').mockResolvedValueOnce([]);

    const allRes = await invokeApp('GET', '/api/ops/centres');
    expect(allRes.statusCode).toBe(200);
    expect(allRes.body.centres).toEqual([]);
    expect(findManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {},
      })
    );

    findManySpy.mockResolvedValueOnce([
      {
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        centreCode: 'DEL-01',
        name: 'Centre One',
        address: '14 Mall Road',
        district: 'North Delhi',
        totalCapacity: 300,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const filteredRes = await invokeApp(
      'GET',
      '/api/ops/centres?district=North%20Delhi&isActive=true'
    );
    expect(filteredRes.statusCode).toBe(200);
    expect(filteredRes.body.centres).toHaveLength(1);
    expect(findManySpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          district: { equals: 'North Delhi', mode: 'insensitive' },
          isActive: true,
        },
      })
    );

    const badFilter = await invokeApp('GET', '/api/ops/centres?isActive=maybe');
    expect(badFilter.statusCode).toBe(400);
    expect(badFilter.body.details.isActive).toBeDefined();
  });
});
