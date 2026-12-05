import http from 'http';
import { Socket } from 'net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AllocationStatus, Prisma } from '../../generated/prisma';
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

function setupInMemoryAllocationStore(centres: Array<{
  id: string;
  centreCode: string;
  name: string;
  district: string;
  totalCapacity: number;
  isActive: boolean;
}>) {
  const allocations: any[] = [];
  let seq = 1;

  vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn(() => {
        const active = centres
          .filter((c) => c.isActive)
          .sort((a, b) => a.centreCode.localeCompare(b.centreCode))
          .map((c) => ({
            id: c.id,
            centreCode: c.centreCode,
            totalCapacity: c.totalCapacity,
          }));
        return Promise.resolve(active);
      }),
      centreAllocation: {
        findMany: vi.fn(({ where }: any) => {
          const filtered = allocations.filter((a) => {
            if (where.examId && a.examId !== where.examId) return false;
            if (where.applicationId?.in && !where.applicationId.in.includes(a.applicationId)) {
              return false;
            }
            return true;
          });
          return Promise.resolve(filtered.map((a) => ({ ...a })));
        }),
        create: vi.fn(({ data }: any) => {
          const centre = centres.find((c) => c.id === data.centreId)!;
          const row = {
            id: `alloc-${seq++}`,
            ...data,
            createdAt: new Date(),
            updatedAt: new Date(),
            centre: {
              id: centre.id,
              centreCode: centre.centreCode,
              name: centre.name,
              district: centre.district,
            },
          };
          allocations.push(row);
          return Promise.resolve({ ...row });
        }),
      },
    };
    return fn(tx);
  }) as any);

  return { allocations };
}

const TEST_ADMIN_KEY = 'vitest-alloc-admin-key-at-least-32';
const EXAM_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const APP_1 = '11111111-1111-4111-8111-111111111111';
const APP_2 = '22222222-2222-4222-8222-222222222222';
const APP_3 = '33333333-3333-4333-8333-333333333333';
const CAND_1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const CAND_2 = 'aaaaaaaa-2222-4222-8222-222222222222';
const CAND_3 = 'aaaaaaaa-3333-4333-8333-333333333333';

describe('Deterministic Centre Allocation API (/api/ops/allocations/run, unit)', () => {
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

  it('requires valid admin credentials and rejects authoritative seat/centre/roll fields', async () => {
    const unauth = await invokeApp('POST', '/api/ops/allocations/run', {
      body: { examId: EXAM_ID, allocations: [{ applicationId: APP_1, candidateId: CAND_1 }] },
    });
    expect(unauth.statusCode).toBe(401);

    const candidateCookie = await invokeApp('POST', '/api/ops/allocations/run', {
      cookie: 'parikshahub_token=candidate-jwt',
      body: { examId: EXAM_ID, allocations: [{ applicationId: APP_1, candidateId: CAND_1 }] },
    });
    expect(candidateCookie.statusCode).toBe(403);

    const extraField = await invokeApp('POST', '/api/ops/allocations/run', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        examId: EXAM_ID,
        allocations: [{ applicationId: APP_1, candidateId: CAND_1, centreId: 'hack' }],
      },
    });
    expect(extraField.statusCode).toBe(400);
  });

  it('rejects duplicate applicationId within the same request payload', async () => {
    const res = await invokeApp('POST', '/api/ops/allocations/run', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        examId: EXAM_ID,
        allocations: [
          { applicationId: APP_1, candidateId: CAND_1 },
          { applicationId: APP_1, candidateId: CAND_2 },
        ],
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe('Validation failed');
  });

  it('deterministically allocates across active centres sorted by centreCode, skipping inactive centres, and returns existing on repeat', async () => {
    setupInMemoryAllocationStore([
      {
        id: 'cen-b',
        centreCode: 'CEN-B',
        name: 'Centre B',
        district: 'South',
        totalCapacity: 2,
        isActive: true,
      },
      {
        id: 'cen-inactive',
        centreCode: 'CEN-0-INACTIVE',
        name: 'Closed Centre',
        district: 'North',
        totalCapacity: 50,
        isActive: false,
      },
      {
        id: 'cen-a',
        centreCode: 'CEN-A',
        name: 'Centre A',
        district: 'North',
        totalCapacity: 2,
        isActive: true,
      },
    ]);

    // Pass candidates in reverse order to prove deterministic sorting by applicationId ASC & centreCode ASC
    const first = await invokeApp('POST', '/api/ops/allocations/run', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        examId: EXAM_ID,
        allocations: [
          { applicationId: APP_3, candidateId: CAND_3 },
          { applicationId: APP_1, candidateId: CAND_1 },
          { applicationId: APP_2, candidateId: CAND_2 },
        ],
      },
    });

    expect(first.statusCode).toBe(201);
    expect(first.body.summary).toEqual({ requested: 3, created: 3, existing: 0 });

    const allocs = first.body.allocations;
    expect(allocs.map((a: any) => a.applicationId)).toEqual([APP_1, APP_2, APP_3]);
    expect(allocs[0].centre.centreCode).toBe('CEN-A');
    expect(allocs[0].seatNumber).toBe('S-0001');
    expect(allocs[1].centre.centreCode).toBe('CEN-A');
    expect(allocs[1].seatNumber).toBe('S-0002');
    expect(allocs[2].centre.centreCode).toBe('CEN-B');
    expect(allocs[2].seatNumber).toBe('S-0001');
    expect(allocs.every((a: any) => a.allocationStatus === AllocationStatus.ALLOCATED)).toBe(true);
    expect(allocs.every((a: any) => a.allocationVersion === 1)).toBe(true);

    // Unique roll numbers
    const rollNumbers = new Set(allocs.map((a: any) => a.rollNumber));
    expect(rollNumbers.size).toBe(3);

    // Repeated call returns existing allocations without reassigning or creating new ones
    const repeat = await invokeApp('POST', '/api/ops/allocations/run', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        examId: EXAM_ID,
        allocations: [
          { applicationId: APP_2, candidateId: CAND_2 },
          { applicationId: APP_1, candidateId: CAND_1 },
          { applicationId: APP_3, candidateId: CAND_3 },
        ],
      },
    });

    expect(repeat.statusCode).toBe(200);
    expect(repeat.body.summary).toEqual({ requested: 3, created: 0, existing: 3 });
    expect(repeat.body.allocations.map((a: any) => a.rollNumber)).toEqual(
      allocs.map((a: any) => a.rollNumber)
    );
  });

  it('produces identical assignments on independent fresh runs regardless of input ordering', async () => {
    const centres = [
      { id: 'c2', centreCode: 'DEL-02', name: 'Two', district: 'Delhi', totalCapacity: 2, isActive: true },
      { id: 'c1', centreCode: 'DEL-01', name: 'One', district: 'Delhi', totalCapacity: 2, isActive: true },
    ];

    setupInMemoryAllocationStore(centres);
    const run1 = await invokeApp('POST', '/api/ops/allocations/run', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        examId: EXAM_ID,
        allocations: [
          { applicationId: APP_1, candidateId: CAND_1 },
          { applicationId: APP_2, candidateId: CAND_2 },
          { applicationId: APP_3, candidateId: CAND_3 },
        ],
      },
    });

    vi.restoreAllMocks();
    setupInMemoryAllocationStore(centres);
    const run2 = await invokeApp('POST', '/api/ops/allocations/run', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        examId: EXAM_ID,
        allocations: [
          { applicationId: APP_3, candidateId: CAND_3 },
          { applicationId: APP_1, candidateId: CAND_1 },
          { applicationId: APP_2, candidateId: CAND_2 },
        ],
      },
    });

    const summarize = (res: any) =>
      res.body.allocations.map((a: any) => ({
        applicationId: a.applicationId,
        centreCode: a.centre.centreCode,
        seatNumber: a.seatNumber,
        rollNumber: a.rollNumber,
      }));

    expect(summarize(run1)).toEqual(summarize(run2));
  });

  it('returns 409 when active centre capacity is insufficient and rejects P2002 database conflicts', async () => {
    setupInMemoryAllocationStore([
      {
        id: 'cen-small',
        centreCode: 'CEN-SMALL',
        name: 'Small Centre',
        district: 'North',
        totalCapacity: 2,
        isActive: true,
      },
    ]);

    const overCap = await invokeApp('POST', '/api/ops/allocations/run', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        examId: EXAM_ID,
        allocations: [
          { applicationId: APP_1, candidateId: CAND_1 },
          { applicationId: APP_2, candidateId: CAND_2 },
          { applicationId: APP_3, candidateId: CAND_3 },
        ],
      },
    });
    expect(overCap.statusCode).toBe(409);
    expect(overCap.body.error).toContain('Insufficient active centre capacity');

    vi.restoreAllMocks();
    vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '6.19.3',
      })
    );
    const p2002Res = await invokeApp('POST', '/api/ops/allocations/run', {
      headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      body: {
        examId: EXAM_ID,
        allocations: [{ applicationId: APP_1, candidateId: CAND_1 }],
      },
    });
    expect(p2002Res.statusCode).toBe(409);
    expect(p2002Res.body.error).toContain('conflict');
  });
});
