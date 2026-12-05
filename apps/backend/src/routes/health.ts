import { Router, Request, Response } from 'express';
import { checkDatabaseConnection } from '../config/prisma';
import { checkRedisConnection } from '../config/redis';
import { checkMinioConnection } from '../config/minio';

export const healthRouter = Router();

/**
 * GET /api/health
 * Checks Express availability along with PostgreSQL, Redis, and MinIO connectivity.
 */
healthRouter.get('/health', async (_req: Request, res: Response) => {
  const [postgres, redis, minio] = await Promise.all([
    checkDatabaseConnection(),
    checkRedisConnection(),
    checkMinioConnection(),
  ]);

  const allDependenciesUp =
    postgres.status === 'up' && redis.status === 'up' && minio.status === 'up';

  res.status(200).json({
    status: allDependenciesUp ? 'ok' : 'degraded',
    project: 'ParikshaHub',
    timestamp: new Date().toISOString(),
    services: {
      backend: { status: 'up', detail: 'Express server running' },
      postgres,
      redis,
      minio,
    },
  });
});
