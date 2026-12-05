import { Router } from 'express';
import {
  bulkGenerateAdmitCardsController,
  downloadCandidateAdmitCardController,
  getCandidateAdmitCardMetaController,
  listAdmitCardJobsController,
  regenerateAdmitCardController,
} from '../controllers/admitCard.controller';
import { requireAdmin, requireAuth } from '../middlewares/auth.middleware';

export const admitCardRouter = Router();

// Admin bulk generation, priority regeneration, and job status endpoints
admitCardRouter.post('/generate', requireAdmin, bulkGenerateAdmitCardsController);
admitCardRouter.post('/regenerate', requireAdmin, regenerateAdmitCardController);
admitCardRouter.get('/jobs', requireAdmin, listAdmitCardJobsController);

// Authenticated candidate admit-card access & PDF download
admitCardRouter.get('/:applicationId', requireAuth, getCandidateAdmitCardMetaController);
admitCardRouter.get('/:applicationId/download', requireAuth, downloadCandidateAdmitCardController);
