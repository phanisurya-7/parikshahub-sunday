import { Router } from 'express';
import { updateMyProfileController } from '../controllers/candidate.controller';
import { requireAuth } from '../middlewares/auth.middleware';

export const candidateRouter = Router();

// Authenticated candidate profile management
candidateRouter.patch('/me', requireAuth, updateMyProfileController);
