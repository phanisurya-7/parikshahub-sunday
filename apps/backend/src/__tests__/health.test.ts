import http from 'http';
import { Socket } from 'net';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { app } from '../app';
import * as prismaConfig from '../config/prisma';
import * as redisConfig from '../config/redis';
import * as minioConfig from '../config/minio';

/**
 * Invokes the Express application in-memory without opening a TCP socket.
 * This exercises Express middleware, routing, and JSON serialization directly.
 */
function requestJson(method: string, path: string): Promise<{ statusCode: number; body: any }> {
  const socket = new Socket();
  const req = new http.IncomingMessage(socket);
  req.method = method;
  req.url = path;
  req.headers = { host: 'localhost' };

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

describe('GET /api/health', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns status "ok" when all backing services are up', async () => {
    vi.spyOn(prismaConfig, 'checkDatabaseConnection').mockResolvedValue({
      status: 'up',
      detail: 'PostgreSQL connected',
    });
    vi.spyOn(redisConfig, 'checkRedisConnection').mockResolvedValue({
      status: 'up',
      detail: 'Redis responded: PONG',
    });
    vi.spyOn(minioConfig, 'checkMinioConnection').mockResolvedValue({
      status: 'up',
      detail: 'Bucket "parikshahub-uploads" ready',
    });

    const { statusCode, body } = await requestJson('GET', '/api/health');

    expect(statusCode).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.project).toBe('ParikshaHub');
    expect(body.services.backend.status).toBe('up');
    expect(body.services.postgres.status).toBe('up');
    expect(body.services.redis.status).toBe('up');
    expect(body.services.minio.status).toBe('up');
  });

  it('returns status "degraded" when a backing service is down', async () => {
    vi.spyOn(prismaConfig, 'checkDatabaseConnection').mockResolvedValue({
      status: 'down',
      detail: 'Connection refused',
    });
    vi.spyOn(redisConfig, 'checkRedisConnection').mockResolvedValue({
      status: 'up',
      detail: 'Redis responded: PONG',
    });
    vi.spyOn(minioConfig, 'checkMinioConnection').mockResolvedValue({
      status: 'up',
      detail: 'Bucket "parikshahub-uploads" ready',
    });

    const { statusCode, body } = await requestJson('GET', '/api/health');

    expect(statusCode).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.services.backend.status).toBe('up');
    expect(body.services.postgres.status).toBe('down');
  });
});
