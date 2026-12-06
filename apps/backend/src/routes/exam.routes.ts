import { Router } from 'express';
import {
  createExamController,
  getExamByIdController,
  listOpenExamsController,
  syncExamController,
} from '../controllers/exam.controller';
import { requireAdmin } from '../middlewares/auth.middleware';

export const examRouter = Router();

// Public examination catalog endpoints
examRouter.get('/', listOpenExamsController);
examRouter.get('/:examId', getExamByIdController);

// Admin-only examination creation and catalog synchronization
examRouter.post('/', requireAdmin, createExamController);
examRouter.post('/:examId/sync', requireAdmin, syncExamController);
