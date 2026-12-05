import { Request, Response, Router } from 'express';
import { checkDatabaseConnection } from '../config/prisma';

export const healthRouter = Router();

/**
 * GET /api/health
 * Checks Exam Operations Service Express availability and exam_ops_db connectivity.
 */
healthRouter.get('/health', async (_req: Request, res: Response) => {
  const postgres = await checkDatabaseConnection();
  const isHealthy = postgres.status === 'up';

  res.status(isHealthy ? 200 : 503).json({
    status: isHealthy ? 'ok' : 'degraded',
    service: 'exam-operations-service',
    project: 'ParikshaHub',
    timestamp: new Date().toISOString(),
    services: {
      examOperations: { status: 'up', detail: 'Express server running' },
      postgres,
    },
  });
});
