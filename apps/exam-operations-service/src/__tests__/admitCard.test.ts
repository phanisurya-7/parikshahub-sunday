import crypto from 'crypto';
import http from 'http';
import { Socket } from 'net';
import { UnrecoverableError } from 'bullmq';
import jwt from 'jsonwebtoken';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdmitCardStatus, AllocationStatus } from '../../generated/prisma';
import { computeSha256Hex, renderAdmitCardPdf } from '../admitCards/pdf';
import {
  AdmitCardJobPayload,
  BULK_ADMIT_CARD_PRIORITY,
  processAdmitCardJob,
  REGENERATE_ADMIT_CARD_PRIORITY,
} from '../admitCards/service';
import * as admitCardService from '../admitCards/service';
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
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: any; raw: Buffer }> {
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

  return new Promise((resolve) => {
    res.end = ((chunk?: Buffer | string) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const raw = Buffer.concat(chunks);
      let parsed: any = null;
      try {
        parsed = JSON.parse(raw.toString('utf8'));
      } catch {
        parsed = raw.toString('utf8');
      }
      resolve({ statusCode: res.statusCode, headers: res.getHeaders() as any, body: parsed, raw });
      return res;
    }) as typeof res.end;

    app(req, res);
  });
}

const TEST_JWT_SECRET = 'vitest-admit-card-jwt-secret-32chars';
const TEST_ADMIN_KEY = 'vitest-admit-card-admin-key-32chars';
const EXAM_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const APP_ID = '11111111-1111-4111-8111-111111111111';
const CAND_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ALLOC_ID = '22222222-2222-4222-8222-222222222222';

describe('Admit Card PDF, Worker, and HTTP APIs (unit)', () => {
  let originalJwt: string | undefined;
  let originalAdmin: string | undefined;
  let cookieA: string;

  beforeAll(() => {
    originalJwt = process.env.JWT_SECRET;
    originalAdmin = process.env.ADMIN_API_KEY;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.ADMIN_API_KEY = TEST_ADMIN_KEY;
    cookieA = `parikshahub_token=${jwt.sign({ sub: CAND_A, email: 'a@example.com' }, TEST_JWT_SECRET)}`;
  });

  afterAll(() => {
    if (originalJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwt;
    if (originalAdmin === undefined) delete process.env.ADMIN_API_KEY;
    else process.env.ADMIN_API_KEY = originalAdmin;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders deterministic PDF 1.4 without inventing exam date or shift', () => {
    const issuedAt = new Date('2026-12-06T03:00:00.000Z');
    const input = {
      candidateName: 'Aarav Sharma',
      applicationNumber: 'APP-2026-0001',
      examTitle: 'Combined Civil Services Exam',
      examCode: 'CCSE-2026',
      rollNumber: 'EX-CCSE-000001',
      centreCode: 'DEL-01',
      centreName: 'Civil Lines School',
      centreAddress: '14 Mall Road',
      district: 'North Delhi',
      seatNumber: 'S-0001',
      version: 1,
      issuedAt,
    };

    const pdf1 = renderAdmitCardPdf(input);
    const pdf2 = renderAdmitCardPdf(input);
    const text = pdf1.toString('ascii');

    expect(pdf1.subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');
    expect(text).toContain('%%EOF');
    expect(text).toContain('Aarav Sharma');
    expect(text).toContain('APP-2026-0001');
    expect(text).toContain('CCSE-2026');
    expect(text).toContain('EX-CCSE-000001');
    expect(text).toContain('Civil Lines School');
    expect(text).toContain('S-0001');
    expect(text).toContain('Version: v1');
    expect(text.toLowerCase()).not.toContain('shift:');
    expect(computeSha256Hex(pdf1)).toBe(computeSha256Hex(pdf2));
  });

  it('uses priority 1 for regeneration ahead of bulk priority 10 and validates prerequisites in worker', async () => {
    expect(REGENERATE_ADMIT_CARD_PRIORITY).toBeLessThan(BULK_ADMIT_CARD_PRIORITY);

    vi.spyOn(prisma.admitCardJob, 'updateMany').mockResolvedValue({ count: 1 } as any);
    vi.spyOn(prisma.examRef, 'findUnique').mockResolvedValue(null);
    vi.spyOn(prisma.confirmedApplicationRef, 'findUnique').mockResolvedValue(null);
    vi.spyOn(prisma.centreAllocation, 'findUnique').mockResolvedValue(null);

    const payload: AdmitCardJobPayload = {
      jobRecordId: crypto.randomUUID(),
      examId: EXAM_ID,
      applicationId: APP_ID,
      candidateId: CAND_A,
      allocationId: ALLOC_ID,
      targetVersion: 1,
      isRegeneration: false,
      correlationId: crypto.randomUUID(),
    };

    await expect(
      processAdmitCardJob(payload, {
        storage: {
          ensureBucketExists: vi.fn(),
          uploadPdf: vi.fn(),
          getPdfBuffer: vi.fn(),
        },
        logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('rejects cancelled allocation, skips duplicate ISSUED upload, and propagates object-storage errors for retry', async () => {
    vi.spyOn(prisma.admitCardJob, 'updateMany').mockResolvedValue({ count: 1 } as any);
    vi.spyOn(prisma.examRef, 'findUnique').mockResolvedValue({
      id: 'exref-1',
      sourceExamId: EXAM_ID,
      examCode: 'CCSE-2026',
      title: 'Civil Services Exam',
      status: 'OPEN',
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);
    vi.spyOn(prisma.confirmedApplicationRef, 'findUnique').mockResolvedValue({
      id: 'conf-1',
      applicationId: APP_ID,
      applicationNumber: 'APP-2026-0001',
      candidateId: CAND_A,
      candidateFullName: 'Aarav Sharma',
      examId: EXAM_ID,
      sourceEventId: crypto.randomUUID(),
      confirmedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);

    const basePayload: AdmitCardJobPayload = {
      jobRecordId: crypto.randomUUID(),
      examId: EXAM_ID,
      applicationId: APP_ID,
      candidateId: CAND_A,
      allocationId: ALLOC_ID,
      targetVersion: 1,
      isRegeneration: false,
      correlationId: crypto.randomUUID(),
    };

    // 1. Cancelled allocation -> UnrecoverableError
    vi.spyOn(prisma.centreAllocation, 'findUnique').mockResolvedValueOnce({
      id: ALLOC_ID,
      examId: EXAM_ID,
      applicationId: APP_ID,
      candidateId: CAND_A,
      centreId: 'cen-1',
      seatNumber: 'S-0001',
      rollNumber: 'EX-001',
      allocationStatus: AllocationStatus.CANCELLED,
      allocationVersion: 1,
      allocatedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      centre: { centreCode: 'DEL-01', name: 'School', address: 'Road', district: 'Delhi' },
      admitCards: [],
    } as any);

    await expect(
      processAdmitCardJob(basePayload, {
        storage: { ensureBucketExists: vi.fn(), uploadPdf: vi.fn(), getPdfBuffer: vi.fn() },
        logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })
    ).rejects.toBeInstanceOf(UnrecoverableError);

    // 2. Duplicate job when ISSUED already exists -> no uploadPdf call
    const uploadMock = vi.fn();
    vi.spyOn(prisma.centreAllocation, 'findUnique').mockResolvedValueOnce({
      id: ALLOC_ID,
      examId: EXAM_ID,
      applicationId: APP_ID,
      candidateId: CAND_A,
      centreId: 'cen-1',
      seatNumber: 'S-0001',
      rollNumber: 'EX-001',
      allocationStatus: AllocationStatus.ALLOCATED,
      allocationVersion: 1,
      allocatedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      centre: { centreCode: 'DEL-01', name: 'School', address: 'Road', district: 'Delhi' },
      admitCards: [
        {
          id: 'card-1',
          allocationId: ALLOC_ID,
          applicationId: APP_ID,
          candidateId: CAND_A,
          examId: EXAM_ID,
          version: 1,
          status: AdmitCardStatus.ISSUED,
          objectKey: 'admit-cards/e/a/v1.pdf',
          checksumSha256: 'abc',
          issuedAt: new Date(),
        },
      ],
    } as any);

    const dupResult = await processAdmitCardJob(basePayload, {
      storage: { ensureBucketExists: vi.fn(), uploadPdf: uploadMock, getPdfBuffer: vi.fn() },
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    expect(dupResult.status).toBe('already_issued');
    expect(uploadMock).not.toHaveBeenCalled();

    // 3. Silo upload failure -> throws retryable Error
    vi.spyOn(prisma.centreAllocation, 'findUnique').mockResolvedValueOnce({
      id: ALLOC_ID,
      examId: EXAM_ID,
      applicationId: APP_ID,
      candidateId: CAND_A,
      centreId: 'cen-1',
      seatNumber: 'S-0001',
      rollNumber: 'EX-001',
      allocationStatus: AllocationStatus.ALLOCATED,
      allocationVersion: 1,
      allocatedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      centre: { centreCode: 'DEL-01', name: 'School', address: 'Road', district: 'Delhi' },
      admitCards: [],
    } as any);

    await expect(
      processAdmitCardJob(basePayload, {
        storage: {
          ensureBucketExists: vi.fn(),
          uploadPdf: vi.fn().mockRejectedValueOnce(new Error('Silo unreachable')),
          getPdfBuffer: vi.fn(),
        },
        logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })
    ).rejects.toThrow('Silo unreachable');
  });

  it('enforces auth/admin rules and safe candidate PDF download responses', async () => {
    const unauth = await invokeApp('GET', `/api/ops/admit-cards/${APP_ID}/download`);
    expect(unauth.statusCode).toBe(401);

    const noAdmin = await invokeApp('POST', '/api/ops/admit-cards/generate', {
      cookie: cookieA,
      body: { examId: EXAM_ID },
    });
    expect(noAdmin.statusCode).toBe(403);

    vi.spyOn(admitCardService, 'downloadCandidateAdmitCardPdf').mockRejectedValueOnce(
      new admitCardService.AdmitCardForbiddenError()
    );
    const forbidden = await invokeApp('GET', `/api/ops/admit-cards/${APP_ID}/download`, {
      cookie: cookieA,
    });
    expect(forbidden.statusCode).toBe(403);

    vi.spyOn(admitCardService, 'downloadCandidateAdmitCardPdf').mockRejectedValueOnce(
      new admitCardService.AdmitCardNotFoundError()
    );
    const notFound = await invokeApp('GET', `/api/ops/admit-cards/${APP_ID}/download`, {
      cookie: cookieA,
    });
    expect(notFound.statusCode).toBe(404);

    const samplePdf = Buffer.from('%PDF-1.4\n%%EOF\n', 'ascii');
    vi.spyOn(admitCardService, 'downloadCandidateAdmitCardPdf').mockResolvedValueOnce({
      buffer: samplePdf,
      filename: 'admit-card-EX-001-v1.pdf',
      checksumSha256: computeSha256Hex(samplePdf),
      version: 1,
    });

    const ok = await invokeApp('GET', `/api/ops/admit-cards/${APP_ID}/download`, {
      cookie: cookieA,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('application/pdf');
    expect(ok.headers['content-disposition']).toContain('admit-card-EX-001-v1.pdf');
    expect(ok.raw.equals(samplePdf)).toBe(true);
  });
});
