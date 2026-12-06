import { Router } from 'express';
import {
  listAdminNotificationsController,
  listDeadLettersController,
  listMyNotificationsController,
  retryDeadLetterController,
} from '../controllers/notification.controller';
import { requireAdmin, requireAuth } from '../middlewares/auth.middleware';

export const notificationRouter = Router();

// Candidate simulated notifications
notificationRouter.get('/my', requireAuth, listMyNotificationsController);

// Admin inspection, department audit, and dead-letter queue retry
notificationRouter.get('/admin', requireAdmin, listAdminNotificationsController);
notificationRouter.get('/admin/dead-letters', requireAdmin, listDeadLettersController);
notificationRouter.post('/admin/dead-letters/:id/retry', requireAdmin, retryDeadLetterController);
