import { Router } from 'express';
import {
  createApplicationController,
  getApplicationByIdController,
  listMyApplicationsController,
} from '../controllers/application.controller';
import { requireAuth } from '../middlewares/auth.middleware';

export const applicationRouter = Router();

// All application routes require an authenticated candidate
applicationRouter.use(requireAuth);

applicationRouter.post('/', createApplicationController);
// Register /me before /:id so "me" is never treated as an application ID
applicationRouter.get('/me', listMyApplicationsController);
applicationRouter.get('/:id', getApplicationByIdController);
