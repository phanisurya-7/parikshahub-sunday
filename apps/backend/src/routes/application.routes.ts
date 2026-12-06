import { Router } from 'express';
import {
  createApplicationController,
  getApplicationByIdController,
  listMyApplicationsController,
  syncApplicationController,
} from '../controllers/application.controller';
import { requireAdmin, requireAuth } from '../middlewares/auth.middleware';

export const applicationRouter = Router();

// Admin-only synchronization for already-confirmed applications (must precede candidate requireAuth)
applicationRouter.post('/:applicationId/sync', requireAdmin, syncApplicationController);

// All candidate application routes require an authenticated candidate
applicationRouter.use(requireAuth);

applicationRouter.post('/', createApplicationController);
// Register /me before /:id so "me" is never treated as an application ID
applicationRouter.get('/me', listMyApplicationsController);
applicationRouter.get('/:id', getApplicationByIdController);
