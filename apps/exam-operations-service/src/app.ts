import express, { NextFunction, Request, Response } from 'express';
import { healthRouter } from './routes/health.routes';

export const app = express();

app.use(express.json());

app.get('/', (_req: Request, res: Response) => {
  res.json({
    project: 'ParikshaHub',
    service: 'exam-operations-service',
    message: 'Exam Operations Service is running. Visit /api/health for status.',
  });
});

app.use('/api', healthRouter);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'API route not found' });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Invalid JSON request body' });
    return;
  }

  console.error('[exam-operations-service] Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});
