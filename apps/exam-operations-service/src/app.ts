import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import { env } from './config/env';
import { admitCardRouter } from './routes/admitCard.routes';
import { allocationRouter } from './routes/allocation.routes';
import { answerSheetRouter } from './routes/answerSheet.routes';
import { centreRouter } from './routes/centre.routes';
import { healthRouter } from './routes/health.routes';

export const app = express();

app.use(
  cors({
    origin: env.corsOrigin,
    credentials: true,
  })
);
app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

app.get('/', (_req: Request, res: Response) => {
  res.json({
    project: 'ParikshaHub',
    service: 'exam-operations-service',
    message: 'Exam Operations Service is running. Visit /api/health for status.',
  });
});

app.use('/api', healthRouter);
app.use('/api/ops/centres', centreRouter);
app.use('/api/ops/allocations', allocationRouter);
app.use('/api/ops/admit-cards', admitCardRouter);
app.use('/api/ops/answer-sheets', answerSheetRouter);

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
