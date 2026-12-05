import { Request, Response, Router } from 'express';
import { checkMinioConnection } from '../config/minio';
import { checkDatabaseConnection } from '../config/prisma';
import { checkRedisConnection } from '../config/redis';

export const healthRouter = Router();

healthRouter.get('/health', async (_req: Request, res: Response) => {
  const [database, redis, minio] = await Promise.all([
    checkDatabaseConnection(),
    checkRedisConnection(),
    checkMinioConnection(),
  ]);

  const healthy =
    database.status === 'up' && redis.status === 'up' && minio.status === 'up';

  res.status(healthy ? 200 : 503).json({
    service: 'result-service',
    status: healthy ? 'ok' : 'degraded',
    database,
    redis,
    storage: minio,
    timestamp: new Date().toISOString(),
  });
});
