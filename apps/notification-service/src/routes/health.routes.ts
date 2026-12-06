import { Request, Response, Router } from 'express';
import { checkDatabaseConnection } from '../config/prisma';
import { checkRedisConnection } from '../config/redis';

export const healthRouter = Router();

healthRouter.get('/health', async (_req: Request, res: Response) => {
  const [database, redis] = await Promise.all([
    checkDatabaseConnection(),
    checkRedisConnection(),
  ]);

  const healthy = database.status === 'up' && redis.status === 'up';

  res.status(healthy ? 200 : 503).json({
    service: 'notification-service',
    status: healthy ? 'ok' : 'degraded',
    database,
    redis,
    timestamp: new Date().toISOString(),
  });
});
