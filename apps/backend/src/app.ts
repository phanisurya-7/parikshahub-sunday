import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env';
import { applicationRouter } from './routes/application.routes';
import { authRouter } from './routes/auth.routes';
import { candidateRouter } from './routes/candidate.routes';
import { examRouter } from './routes/exam.routes';
import { healthRouter } from './routes/health';
import { paymentRouter } from './routes/payment.routes';

export const app = express();

// Allow the Vite React frontend to make cross-origin API calls with HttpOnly cookies
app.use(
  cors({
    origin: env.corsOrigin,
    credentials: true,
  })
);

// Parse incoming JSON request bodies and cookies
app.use(express.json());
app.use(cookieParser());

// Basic root route
app.get('/', (_req, res) => {
  res.json({
    project: 'ParikshaHub',
    message: 'ParikshaHub API is running. Visit /api/health for service status.',
  });
});

// Mount health-check, authentication, candidate, exam, and application routes
app.use('/api', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api/candidates', candidateRouter);
app.use('/api/exams', examRouter);
app.use('/api/applications', applicationRouter);
app.use('/api/payments', paymentRouter);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'API route not found' });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Invalid JSON request body' });
    return;
  }

  console.error('[backend] Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});
