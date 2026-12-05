import http from 'http';
import { Socket } from 'net';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { app } from '../app';
import { EVENT_TYPES, QUEUE_NAMES } from '../config/contracts';
import * as prismaConfig from '../config/prisma';

function invokeApp(method: 'GET' | 'POST', path: string): Promise<{ statusCode: number; body: any }> {
  const socket = new Socket();
  const req = new http.IncomingMessage(socket);
  req.method = method;
  req.url = path;
  req.headers = { host: 'localhost' };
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

describe('Exam Operations Service foundation API', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reuses shared @parikshahub/contracts definitions', () => {
    expect(EVENT_TYPES.ADMIT_CARD_ISSUED).toBe('AdmitCardIssued');
    expect(QUEUE_NAMES.ADMIT_CARD_JOBS).toBe('admit-card.jobs');
  });

  it('returns 200 ok on GET /api/health when exam_ops_db is reachable', async () => {
    vi.spyOn(prismaConfig, 'checkDatabaseConnection').mockResolvedValueOnce({
      status: 'up',
      detail: 'PostgreSQL (exam_ops_db) connected',
    });

    const { statusCode, body } = await invokeApp('GET', '/api/health');

    expect(statusCode).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.service).toBe('exam-operations-service');
    expect(body.services.postgres.status).toBe('up');
  });

  it('returns 503 degraded on GET /api/health when exam_ops_db is unreachable', async () => {
    vi.spyOn(prismaConfig, 'checkDatabaseConnection').mockResolvedValueOnce({
      status: 'down',
      detail: 'Connection refused',
    });

    const { statusCode, body } = await invokeApp('GET', '/api/health');

    expect(statusCode).toBe(503);
    expect(body.status).toBe('degraded');
    expect(body.services.postgres.status).toBe('down');
  });

  it('returns 404 JSON for unimplemented routes', async () => {
    const { statusCode, body } = await invokeApp('GET', '/api/ops/nonexistent');

    expect(statusCode).toBe(404);
    expect(body.error).toBe('API route not found');
  });
});
