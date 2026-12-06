import http from 'http';
import { Socket } from 'net';
import jwt from 'jsonwebtoken';
import { ApplicationStatus, ExamStatus, Prisma } from '@prisma/client';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { app } from '../app';
import { prisma } from '../config/prisma';
import { AUTH_COOKIE_NAME } from '../services/auth.service';

interface TestResponse {
  statusCode: number;
  body: any;
}

function invokeApp(
  method: 'GET' | 'POST',
  path: string,
  options?: {
    body?: Record<string, unknown>;
    cookie?: string;
    headers?: Record<string, string>;
  }
): Promise<TestResponse> {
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
const TEST_ADMIN_KEY = 'vitest-only-admin-api-key-32-chars';
const CANDIDATE_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CANDIDATE_B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const EXAM_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const APPLICATION_ID = '11111111-2222-4333-8444-555555555555';

describe('Exam & ExamApplication APIs (mocked Prisma)', () => {
  let originalJwtSecret: string | undefined;
  let originalAdminKey: string | undefined;
  let candidateACookie: string;
  let candidateBCookie: string;

  beforeAll(() => {
    originalJwtSecret = process.env.JWT_SECRET;
    originalAdminKey = process.env.ADMIN_API_KEY;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.ADMIN_API_KEY = TEST_ADMIN_KEY;

    candidateACookie = `${AUTH_COOKIE_NAME}=${jwt.sign(
      { sub: CANDIDATE_A_ID, email: 'a@example.com' },
      TEST_JWT_SECRET,
      { expiresIn: '1h' }
    )}`;
    candidateBCookie = `${AUTH_COOKIE_NAME}=${jwt.sign(
      { sub: CANDIDATE_B_ID, email: 'b@example.com' },
      TEST_JWT_SECRET,
      { expiresIn: '1h' }
    )}`;
  });

  afterAll(() => {
    if (originalJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalJwtSecret;
    }
    if (originalAdminKey === undefined) {
      delete process.env.ADMIN_API_KEY;
    } else {
      process.env.ADMIN_API_KEY = originalAdminKey;
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Exam APIs (/api/exams)', () => {
    const startDate = new Date('2026-12-01T00:00:00.000Z');
    const endDate = new Date('2026-12-31T23:59:59.000Z');
    const now = new Date('2026-12-05T15:00:00.000Z');

    it('allows an authorized admin to create an exam and emits ExamCatalogUpserted outbox event', async () => {
      const createdExam = {
        id: EXAM_ID,
        examCode: 'GATE-CS-2026',
        title: 'GATE Computer Science 2026',
        description: 'National level engineering entrance exam',
        applicationStartDate: startDate,
        applicationEndDate: endDate,
        applicationFee: new Prisma.Decimal('1500.00'),
        status: ExamStatus.OPEN,
        createdAt: now,
        updatedAt: now,
      };
      const examCreateMock = vi.fn().mockResolvedValueOnce(createdExam);
      const outboxCreateMock = vi.fn().mockResolvedValueOnce({ id: 'outbox-exam-1' });
      vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) =>
        fn({
          exam: { create: examCreateMock },
          outboxEvent: { create: outboxCreateMock },
        })) as any);

      const { statusCode, body } = await invokeApp('POST', '/api/exams', {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
        body: {
          examCode: 'gate-cs-2026',
          title: 'GATE Computer Science 2026',
          description: 'National level engineering entrance exam',
          applicationStartDate: startDate.toISOString(),
          applicationEndDate: endDate.toISOString(),
          applicationFee: 1500,
          status: 'OPEN',
        },
      });

      expect(statusCode).toBe(201);
      expect(body.message).toBe('Exam created successfully');
      expect(body.exam.examCode).toBe('GATE-CS-2026');
      expect(body.exam.status).toBe('OPEN');
      expect(examCreateMock).toHaveBeenCalledTimes(1);
      expect(outboxCreateMock).toHaveBeenCalledTimes(1);
      expect(outboxCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            aggregateType: 'Exam',
            aggregateId: EXAM_ID,
            eventType: 'ExamCatalogUpserted',
            eventVersion: 1,
          }),
        })
      );
    });

    it('prevents ordinary candidates and unauthenticated callers from creating exams', async () => {
      const createSpy = vi.spyOn(prisma.exam, 'create');

      const candidateRes = await invokeApp('POST', '/api/exams', {
        cookie: candidateACookie,
        body: {
          examCode: 'TEST-1',
          title: 'Unauthorized Exam',
          applicationStartDate: startDate.toISOString(),
          applicationEndDate: endDate.toISOString(),
          applicationFee: 100,
        },
      });
      expect(candidateRes.statusCode).toBe(403);
      expect(candidateRes.body.error).toContain('admin');

      const unauthRes = await invokeApp('POST', '/api/exams', {
        body: {
          examCode: 'TEST-2',
          title: 'Unauthorized Exam',
          applicationStartDate: startDate.toISOString(),
          applicationEndDate: endDate.toISOString(),
          applicationFee: 100,
        },
      });
      expect(unauthRes.statusCode).toBe(401);

      const wrongKeyRes = await invokeApp('POST', '/api/exams', {
        headers: { 'x-admin-api-key': 'wrong-key' },
        body: {
          examCode: 'TEST-3',
          title: 'Unauthorized Exam',
          applicationStartDate: startDate.toISOString(),
          applicationEndDate: endDate.toISOString(),
          applicationFee: 100,
        },
      });
      expect(wrongKeyRes.statusCode).toBe(403);
      expect(createSpy).not.toHaveBeenCalled();
    });

    it('validates exam date order and non-negative applicationFee', async () => {
      const createSpy = vi.spyOn(prisma.exam, 'create');

      const badDates = await invokeApp('POST', '/api/exams', {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
        body: {
          examCode: 'BAD-DATES',
          title: 'Invalid Date Window Exam',
          applicationStartDate: endDate.toISOString(),
          applicationEndDate: startDate.toISOString(),
          applicationFee: 500,
        },
      });
      expect(badDates.statusCode).toBe(400);
      expect(badDates.body.details.applicationEndDate).toBeDefined();

      const negativeFee = await invokeApp('POST', '/api/exams', {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
        body: {
          examCode: 'NEG-FEE',
          title: 'Negative Fee Exam',
          applicationStartDate: startDate.toISOString(),
          applicationEndDate: endDate.toISOString(),
          applicationFee: -50,
        },
      });
      expect(negativeFee.statusCode).toBe(400);
      expect(negativeFee.body.details.applicationFee).toBeDefined();
      expect(createSpy).not.toHaveBeenCalled();
    });

    it('lists only currently OPEN examinations with active application windows', async () => {
      const openExam = {
        id: EXAM_ID,
        examCode: 'GATE-CS-2026',
        title: 'GATE Computer Science 2026',
        description: null,
        applicationStartDate: startDate,
        applicationEndDate: endDate,
        applicationFee: new Prisma.Decimal('1500.00'),
        status: ExamStatus.OPEN,
        createdAt: now,
        updatedAt: now,
      };

      const findManySpy = vi.spyOn(prisma.exam, 'findMany').mockResolvedValueOnce([openExam]);

      const { statusCode, body } = await invokeApp('GET', '/api/exams');

      expect(statusCode).toBe(200);
      expect(body.exams).toHaveLength(1);
      expect(body.exams[0].examCode).toBe('GATE-CS-2026');
      expect(findManySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: ExamStatus.OPEN,
            applicationStartDate: { lte: expect.any(Date) },
            applicationEndDate: { gt: expect.any(Date) },
          },
        })
      );
    });

    it('returns exam details on GET /api/exams/:examId and 404 when missing', async () => {
      vi.spyOn(prisma.exam, 'findUnique')
        .mockResolvedValueOnce({
          id: EXAM_ID,
          examCode: 'GATE-CS-2026',
          title: 'GATE Computer Science 2026',
          description: null,
          applicationStartDate: startDate,
          applicationEndDate: endDate,
          applicationFee: new Prisma.Decimal('1500.00'),
          status: ExamStatus.OPEN,
          createdAt: now,
          updatedAt: now,
        })
        .mockResolvedValueOnce(null);

      const found = await invokeApp('GET', `/api/exams/${EXAM_ID}`);
      expect(found.statusCode).toBe(200);
      expect(found.body.exam.id).toBe(EXAM_ID);

      const missing = await invokeApp('GET', `/api/exams/${EXAM_ID}`);
      expect(missing.statusCode).toBe(404);
    });

    it('POST /api/exams/:examId/sync allows authorized admin, preserves existing exam, emits ExamCatalogUpserted.v1, and handles retries safely', async () => {
      const existingExam = {
        id: EXAM_ID,
        examCode: 'CCSE-2026',
        title: 'Combined Civil Services Preliminary Exam 2026',
        description: null,
        applicationStartDate: startDate,
        applicationEndDate: endDate,
        applicationFee: new Prisma.Decimal('500.00'),
        status: ExamStatus.OPEN,
        createdAt: now,
        updatedAt: now,
      };

      const examFindUniqueMock = vi.fn().mockResolvedValue(existingExam);
      const examCreateMock = vi.fn();
      const examUpdateMock = vi.fn();
      const outboxCreateMock = vi.fn().mockResolvedValue({ id: 'outbox-sync-1' });

      vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) =>
        fn({
          exam: {
            findUnique: examFindUniqueMock,
            create: examCreateMock,
            update: examUpdateMock,
          },
          outboxEvent: { create: outboxCreateMock },
        })) as any);

      const first = await invokeApp('POST', `/api/exams/${EXAM_ID}/sync`, {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      });

      expect(first.statusCode).toBe(200);
      expect(first.body.message).toBe('Exam synchronization event queued');
      expect(first.body.exam.id).toBe(EXAM_ID);
      expect(first.body.exam.examCode).toBe('CCSE-2026');
      expect(first.body.outboxEventId).toBeTruthy();
      expect(examCreateMock).not.toHaveBeenCalled();
      expect(examUpdateMock).not.toHaveBeenCalled();
      expect(outboxCreateMock).toHaveBeenCalledTimes(1);
      expect(outboxCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            aggregateType: 'Exam',
            aggregateId: EXAM_ID,
            eventType: 'ExamCatalogUpserted',
            eventVersion: 1,
            payload: expect.objectContaining({
              examId: EXAM_ID,
              examCode: 'CCSE-2026',
              title: 'Combined Civil Services Preliminary Exam 2026',
              status: 'OPEN',
              applicationFee: '500',
            }),
          }),
        })
      );

      // Repeated synchronization succeeds cleanly without creating/modifying exams
      const second = await invokeApp('POST', `/api/exams/${EXAM_ID}/sync`, {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      });
      expect(second.statusCode).toBe(200);
      expect(second.body.exam.id).toBe(EXAM_ID);
      expect(second.body.outboxEventId).toBeTruthy();
      expect(second.body.outboxEventId).not.toBe(first.body.outboxEventId);
      expect(examCreateMock).not.toHaveBeenCalled();
      expect(examUpdateMock).not.toHaveBeenCalled();
      expect(outboxCreateMock).toHaveBeenCalledTimes(2);
    });

    it('POST /api/exams/:examId/sync rejects unauthorized callers and returns 404 for missing exams', async () => {
      const txSpy = vi.spyOn(prisma, '$transaction');

      const missingHeaderRes = await invokeApp('POST', `/api/exams/${EXAM_ID}/sync`);
      expect(missingHeaderRes.statusCode).toBe(401);

      const candidateRes = await invokeApp('POST', `/api/exams/${EXAM_ID}/sync`, {
        cookie: candidateACookie,
      });
      expect(candidateRes.statusCode).toBe(403);

      const wrongKeyRes = await invokeApp('POST', `/api/exams/${EXAM_ID}/sync`, {
        headers: { 'x-admin-api-key': 'wrong-admin-key' },
      });
      expect(wrongKeyRes.statusCode).toBe(403);
      expect(txSpy).not.toHaveBeenCalled();

      const invalidIdRes = await invokeApp('POST', '/api/exams/not-a-uuid/sync', {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      });
      expect(invalidIdRes.statusCode).toBe(400);
      expect(txSpy).not.toHaveBeenCalled();

      const outboxCreateMock = vi.fn();
      txSpy.mockImplementation((async (fn: any) =>
        fn({
          exam: { findUnique: vi.fn().mockResolvedValueOnce(null) },
          outboxEvent: { create: outboxCreateMock },
        })) as any);

      const notFoundRes = await invokeApp('POST', `/api/exams/${EXAM_ID}/sync`, {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      });
      expect(notFoundRes.statusCode).toBe(404);
      expect(notFoundRes.body.error).toBe('Exam not found');
      expect(outboxCreateMock).not.toHaveBeenCalled();
    });
  });

  describe('Application APIs (/api/applications)', () => {
    const activeStart = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const activeEnd = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const now = new Date();

    it('allows an authenticated candidate to apply for an OPEN active exam in DRAFT status', async () => {
      vi.spyOn(prisma.exam, 'findUnique').mockResolvedValueOnce({
        id: EXAM_ID,
        status: ExamStatus.OPEN,
        applicationStartDate: activeStart,
        applicationEndDate: activeEnd,
      } as any);
      vi.spyOn(prisma.examApplication, 'findUnique').mockResolvedValueOnce(null);

      let createPayload: any;
      const createSpy = vi
        .spyOn(prisma.examApplication, 'create')
        .mockImplementationOnce(((args: any) => {
          createPayload = args.data;
          return Promise.resolve({
            id: APPLICATION_ID,
            candidateId: args.data.candidateId,
            examId: args.data.examId,
            applicationNumber: args.data.applicationNumber,
            status: args.data.status,
            createdAt: now,
            updatedAt: now,
            exam: {
              id: EXAM_ID,
              examCode: 'GATE-CS-2026',
              title: 'GATE Computer Science 2026',
              applicationStartDate: activeStart,
              applicationEndDate: activeEnd,
              applicationFee: new Prisma.Decimal('1500.00'),
              status: ExamStatus.OPEN,
            },
          }) as any;
        }) as any);

      const { statusCode, body } = await invokeApp('POST', '/api/applications', {
        cookie: candidateACookie,
        body: { examId: EXAM_ID },
      });

      expect(statusCode).toBe(201);
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(createPayload.candidateId).toBe(CANDIDATE_A_ID);
      expect(createPayload.examId).toBe(EXAM_ID);
      expect(createPayload.status).toBe(ApplicationStatus.DRAFT);
      expect(createPayload.applicationNumber).toMatch(/^APP-\d{4}-[A-F0-9]{8}$/);
      expect(body.application.status).toBe('DRAFT');
      expect(body.application.candidateId).toBe(CANDIDATE_A_ID);
    });

    it('rejects requests that attempt to supply candidateId in body', async () => {
      const createSpy = vi.spyOn(prisma.examApplication, 'create');

      const { statusCode, body } = await invokeApp('POST', '/api/applications', {
        cookie: candidateACookie,
        body: { examId: EXAM_ID, candidateId: CANDIDATE_B_ID },
      });

      expect(statusCode).toBe(400);
      expect(body.error).toBe('Validation failed');
      expect(createSpy).not.toHaveBeenCalled();
    });

    it('returns HTTP 409 on duplicate application (pre-check and P2002 race condition)', async () => {
      vi.spyOn(prisma.exam, 'findUnique')
        .mockResolvedValueOnce({
          id: EXAM_ID,
          status: ExamStatus.OPEN,
          applicationStartDate: activeStart,
          applicationEndDate: activeEnd,
        } as any)
        .mockResolvedValueOnce({
          id: EXAM_ID,
          status: ExamStatus.OPEN,
          applicationStartDate: activeStart,
          applicationEndDate: activeEnd,
        } as any);

      vi.spyOn(prisma.examApplication, 'findUnique')
        .mockResolvedValueOnce({ id: APPLICATION_ID } as any)
        .mockResolvedValueOnce(null);

      vi.spyOn(prisma.examApplication, 'create').mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: '6.19.3',
          meta: { target: ['candidate_id', 'exam_id'] },
        })
      );

      const duplicateRes = await invokeApp('POST', '/api/applications', {
        cookie: candidateACookie,
        body: { examId: EXAM_ID },
      });
      expect(duplicateRes.statusCode).toBe(409);
      expect(duplicateRes.body.error).toBe('You have already applied for this exam');

      const raceRes = await invokeApp('POST', '/api/applications', {
        cookie: candidateACookie,
        body: { examId: EXAM_ID },
      });
      expect(raceRes.statusCode).toBe(409);
      expect(raceRes.body.error).toBe('You have already applied for this exam');
    });

    it('rejects applications for CLOSED or expired exams', async () => {
      vi.spyOn(prisma.exam, 'findUnique')
        .mockResolvedValueOnce({
          id: EXAM_ID,
          status: ExamStatus.CLOSED,
          applicationStartDate: activeStart,
          applicationEndDate: activeEnd,
        } as any)
        .mockResolvedValueOnce({
          id: EXAM_ID,
          status: ExamStatus.OPEN,
          applicationStartDate: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
          applicationEndDate: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000),
        } as any);

      const closedRes = await invokeApp('POST', '/api/applications', {
        cookie: candidateACookie,
        body: { examId: EXAM_ID },
      });
      expect(closedRes.statusCode).toBe(400);
      expect(closedRes.body.error).toBe('This exam is not open for applications');

      const expiredRes = await invokeApp('POST', '/api/applications', {
        cookie: candidateACookie,
        body: { examId: EXAM_ID },
      });
      expect(expiredRes.statusCode).toBe(400);
      expect(expiredRes.body.error).toBe('Application window for this exam has closed');
    });

    it('lists only logged-in candidate applications on GET /api/applications/me', async () => {
      const findManySpy = vi.spyOn(prisma.examApplication, 'findMany').mockResolvedValueOnce([
        {
          id: APPLICATION_ID,
          candidateId: CANDIDATE_A_ID,
          examId: EXAM_ID,
          applicationNumber: 'APP-2026-1234ABCD',
          status: ApplicationStatus.DRAFT,
          createdAt: now,
          updatedAt: now,
          exam: {
            id: EXAM_ID,
            examCode: 'GATE-CS-2026',
            title: 'GATE Computer Science 2026',
            applicationStartDate: activeStart,
            applicationEndDate: activeEnd,
            applicationFee: new Prisma.Decimal('1500.00'),
            status: ExamStatus.OPEN,
          },
        } as any,
      ]);

      const { statusCode, body } = await invokeApp('GET', '/api/applications/me', {
        cookie: candidateACookie,
      });

      expect(statusCode).toBe(200);
      expect(body.applications).toHaveLength(1);
      expect(findManySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { candidateId: CANDIDATE_A_ID },
        })
      );
    });

    it('prevents a candidate from viewing another candidate application on GET /api/applications/:id', async () => {
      vi.spyOn(prisma.examApplication, 'findUnique')
        .mockResolvedValueOnce({
          id: APPLICATION_ID,
          candidateId: CANDIDATE_A_ID,
          examId: EXAM_ID,
          applicationNumber: 'APP-2026-1234ABCD',
          status: ApplicationStatus.DRAFT,
          createdAt: now,
          updatedAt: now,
        } as any)
        .mockResolvedValueOnce({
          id: APPLICATION_ID,
          candidateId: CANDIDATE_A_ID,
          examId: EXAM_ID,
          applicationNumber: 'APP-2026-1234ABCD',
          status: ApplicationStatus.DRAFT,
          createdAt: now,
          updatedAt: now,
        } as any);

      const ownerRes = await invokeApp('GET', `/api/applications/${APPLICATION_ID}`, {
        cookie: candidateACookie,
      });
      expect(ownerRes.statusCode).toBe(200);
      expect(ownerRes.body.application.id).toBe(APPLICATION_ID);

      const otherRes = await invokeApp('GET', `/api/applications/${APPLICATION_ID}`, {
        cookie: candidateBCookie,
      });
      expect(otherRes.statusCode).toBe(403);
      expect(otherRes.body).toEqual({
        error: 'You do not have permission to view this application',
      });
    });

    it('POST /api/applications/:applicationId/sync synchronizes a CONFIRMED application via ApplicationConfirmed.v1 outbox and supports retries safely', async () => {
      const paymentUpdatedAt = new Date('2026-12-06T12:00:00.000Z');
      const confirmedAppRecord = {
        id: APPLICATION_ID,
        candidateId: CANDIDATE_A_ID,
        examId: EXAM_ID,
        applicationNumber: 'APP-2026-F8B1E8D6',
        status: ApplicationStatus.CONFIRMED,
        createdAt: now,
        updatedAt: now,
        exam: {
          id: EXAM_ID,
          examCode: 'CCSE-2026',
          title: 'Combined Civil Services Preliminary Exam 2026',
          applicationStartDate: activeStart,
          applicationEndDate: activeEnd,
          applicationFee: new Prisma.Decimal('500.00'),
          status: ExamStatus.OPEN,
        },
        candidate: {
          fullName: 'phani',
          dateOfBirth: new Date('2000-01-15T00:00:00.000Z'),
          email: 'phani7@gmail.com',
          phone: '+919876543210',
        },
        payments: [
          {
            id: '1a0f1ba9-859d-467e-a19d-e6400f3a7ef5',
            gatewayTransactionId: 'SIM-DEV-5FA448F8',
            updatedAt: paymentUpdatedAt,
          },
        ],
      };

      const findUniqueMock = vi.fn().mockResolvedValue(confirmedAppRecord);
      const appUpdateMock = vi.fn();
      const paymentUpdateMock = vi.fn();
      const outboxCreateMock = vi.fn().mockResolvedValue({ id: 'outbox-app-sync' });

      vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) =>
        fn({
          examApplication: { findUnique: findUniqueMock, update: appUpdateMock },
          payment: { update: paymentUpdateMock },
          outboxEvent: { create: outboxCreateMock },
        })) as any);

      const first = await invokeApp('POST', `/api/applications/${APPLICATION_ID}/sync`, {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
        body: {
          candidateId: CANDIDATE_A_ID,
          examId: EXAM_ID,
        },
      });

      expect(first.statusCode).toBe(200);
      expect(first.body.message).toBe('Application synchronization event queued');
      expect(first.body.application.id).toBe(APPLICATION_ID);
      expect(first.body.application.status).toBe('CONFIRMED');
      expect(first.body.paymentId).toBe('1a0f1ba9-859d-467e-a19d-e6400f3a7ef5');
      expect(first.body.outboxEventId).toBeTruthy();
      expect(appUpdateMock).not.toHaveBeenCalled();
      expect(paymentUpdateMock).not.toHaveBeenCalled();
      expect(outboxCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            aggregateType: 'ExamApplication',
            aggregateId: APPLICATION_ID,
            eventType: 'ApplicationConfirmed',
            eventVersion: 1,
            payload: expect.objectContaining({
              applicationId: APPLICATION_ID,
              applicationNumber: 'APP-2026-F8B1E8D6',
              candidateId: CANDIDATE_A_ID,
              examId: EXAM_ID,
              paymentId: '1a0f1ba9-859d-467e-a19d-e6400f3a7ef5',
              gatewayTransactionId: 'SIM-DEV-5FA448F8',
              confirmedAt: paymentUpdatedAt.toISOString(),
              candidateSnapshot: expect.objectContaining({
                fullName: 'phani',
                dateOfBirth: '2000-01-15',
                email: 'phani7@gmail.com',
                phone: '+919876543210',
              }),
            }),
          }),
        })
      );

      // Repeated synchronization succeeds without altering application or payment
      const second = await invokeApp('POST', `/api/applications/${APPLICATION_ID}/sync`, {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      });
      expect(second.statusCode).toBe(200);
      expect(second.body.outboxEventId).toBeTruthy();
      expect(second.body.outboxEventId).not.toBe(first.body.outboxEventId);
      expect(appUpdateMock).not.toHaveBeenCalled();
      expect(paymentUpdateMock).not.toHaveBeenCalled();
      expect(outboxCreateMock).toHaveBeenCalledTimes(2);
    });

    it('POST /api/applications/:applicationId/sync enforces admin auth, validates input, and rejects non-confirmed/mismatched/missing applications', async () => {
      const txSpy = vi.spyOn(prisma, '$transaction');

      const missingAuth = await invokeApp('POST', `/api/applications/${APPLICATION_ID}/sync`);
      expect(missingAuth.statusCode).toBe(401);

      const candidateAuth = await invokeApp('POST', `/api/applications/${APPLICATION_ID}/sync`, {
        cookie: candidateACookie,
      });
      expect(candidateAuth.statusCode).toBe(403);

      const wrongKey = await invokeApp('POST', `/api/applications/${APPLICATION_ID}/sync`, {
        headers: { 'x-admin-api-key': 'wrong-admin-key' },
      });
      expect(wrongKey.statusCode).toBe(403);

      const badParam = await invokeApp('POST', '/api/applications/not-a-uuid/sync', {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      });
      expect(badParam.statusCode).toBe(400);
      expect(txSpy).not.toHaveBeenCalled();

      const outboxCreateMock = vi.fn();
      const findUniqueMock = vi
        .fn()
        // 1. Missing application
        .mockResolvedValueOnce(null)
        // 2. Non-confirmed application
        .mockResolvedValueOnce({
          id: APPLICATION_ID,
          candidateId: CANDIDATE_A_ID,
          examId: EXAM_ID,
          applicationNumber: 'APP-2026-DRAFT',
          status: ApplicationStatus.PAYMENT_PENDING,
          createdAt: now,
          updatedAt: now,
          exam: {
            id: EXAM_ID,
            examCode: 'CCSE-2026',
            title: 'CCSE',
            applicationStartDate: activeStart,
            applicationEndDate: activeEnd,
            applicationFee: new Prisma.Decimal('500.00'),
            status: ExamStatus.OPEN,
          },
          candidate: {
            fullName: 'phani',
            dateOfBirth: new Date('2000-01-15T00:00:00.000Z'),
            email: 'phani7@gmail.com',
            phone: '+919876543210',
          },
          payments: [],
        })
        // 3. Mismatched candidateId
        .mockResolvedValueOnce({
          id: APPLICATION_ID,
          candidateId: CANDIDATE_A_ID,
          examId: EXAM_ID,
          applicationNumber: 'APP-2026-CONF',
          status: ApplicationStatus.CONFIRMED,
          createdAt: now,
          updatedAt: now,
          exam: {
            id: EXAM_ID,
            examCode: 'CCSE-2026',
            title: 'CCSE',
            applicationStartDate: activeStart,
            applicationEndDate: activeEnd,
            applicationFee: new Prisma.Decimal('500.00'),
            status: ExamStatus.OPEN,
          },
          candidate: {
            fullName: 'phani',
            dateOfBirth: new Date('2000-01-15T00:00:00.000Z'),
            email: 'phani7@gmail.com',
            phone: '+919876543210',
          },
          payments: [
            {
              id: '1a0f1ba9-859d-467e-a19d-e6400f3a7ef5',
              gatewayTransactionId: 'SIM-DEV-5FA448F8',
              updatedAt: now,
            },
          ],
        })
        // 4. CONFIRMED without SUCCESS payment
        .mockResolvedValueOnce({
          id: APPLICATION_ID,
          candidateId: CANDIDATE_A_ID,
          examId: EXAM_ID,
          applicationNumber: 'APP-2026-NOPAY',
          status: ApplicationStatus.CONFIRMED,
          createdAt: now,
          updatedAt: now,
          exam: {
            id: EXAM_ID,
            examCode: 'CCSE-2026',
            title: 'CCSE',
            applicationStartDate: activeStart,
            applicationEndDate: activeEnd,
            applicationFee: new Prisma.Decimal('500.00'),
            status: ExamStatus.OPEN,
          },
          candidate: {
            fullName: 'phani',
            dateOfBirth: new Date('2000-01-15T00:00:00.000Z'),
            email: 'phani7@gmail.com',
            phone: '+919876543210',
          },
          payments: [],
        });

      txSpy.mockImplementation((async (fn: any) =>
        fn({
          examApplication: { findUnique: findUniqueMock },
          outboxEvent: { create: outboxCreateMock },
        })) as any);

      const notFound = await invokeApp('POST', `/api/applications/${APPLICATION_ID}/sync`, {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      });
      expect(notFound.statusCode).toBe(404);

      const notConfirmed = await invokeApp('POST', `/api/applications/${APPLICATION_ID}/sync`, {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      });
      expect(notConfirmed.statusCode).toBe(409);
      expect(notConfirmed.body.error).toContain('CONFIRMED');

      const mismatchCandidate = await invokeApp('POST', `/api/applications/${APPLICATION_ID}/sync`, {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
        body: { candidateId: CANDIDATE_B_ID },
      });
      expect(mismatchCandidate.statusCode).toBe(409);
      expect(mismatchCandidate.body.error).toContain('candidateId');

      const noSuccessPayment = await invokeApp('POST', `/api/applications/${APPLICATION_ID}/sync`, {
        headers: { 'x-admin-api-key': TEST_ADMIN_KEY },
      });
      expect(noSuccessPayment.statusCode).toBe(409);
      expect(noSuccessPayment.body.error).toContain('successful payment');

      expect(outboxCreateMock).not.toHaveBeenCalled();
    });
  });
});
