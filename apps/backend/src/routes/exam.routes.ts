import { Router } from 'express';
import {
  createExamController,
  getExamByIdController,
  listOpenExamsController,
} from '../controllers/exam.controller';
import { requireAdmin } from '../middlewares/auth.middleware';

export const examRouter = Router();

// Public examination catalog endpoints
examRouter.get('/', listOpenExamsController);
examRouter.get('/:examId', getExamByIdController);

// Admin-only examination creation
examRouter.post('/', requireAdmin, createExamController);
