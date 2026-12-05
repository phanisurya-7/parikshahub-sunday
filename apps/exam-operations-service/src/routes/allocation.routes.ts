import { Router } from 'express';
import { runAllocationsController } from '../controllers/allocation.controller';
import { requireAdmin } from '../middlewares/auth.middleware';

export const allocationRouter = Router();

allocationRouter.post('/run', requireAdmin, runAllocationsController);
