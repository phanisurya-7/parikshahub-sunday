import { Router } from 'express';
import {
  createAnswerKeyController,
  getAnswerKeyByIdController,
  getMyScoresController,
  getScoreByApplicationController,
  listAdminObjectionsController,
  listAllAnswerKeysAdminController,
  listMyObjectionsController,
  listPublishedAnswerKeysController,
  listScoresAdminController,
  listScoringJobsAdminController,
  payObjectionController,
  publishAnswerKeyController,
  reviewObjectionController,
  reviseAnswerKeyController,
  submitObjectionController,
  triggerRescoreController,
} from '../controllers/result.controller';
import { requireAdmin, requireAuth } from '../middlewares/auth.middleware';

export const resultRouter = Router();

// Admin Answer-Key Management & Rescoring
resultRouter.post('/answer-keys', requireAdmin, createAnswerKeyController);
resultRouter.post('/answer-keys/:id/publish', requireAdmin, publishAnswerKeyController);
resultRouter.post('/answer-keys/:id/revise', requireAdmin, reviseAnswerKeyController);
resultRouter.post('/rescore', requireAdmin, triggerRescoreController);
resultRouter.get('/admin/answer-keys', requireAdmin, listAllAnswerKeysAdminController);
resultRouter.get('/admin/scores', requireAdmin, listScoresAdminController);
resultRouter.get('/admin/scoring-jobs', requireAdmin, listScoringJobsAdminController);
resultRouter.get('/admin/objections', requireAdmin, listAdminObjectionsController);
resultRouter.post('/objections/:id/review', requireAdmin, reviewObjectionController);

// Public / Authenticated Published Answer Keys
resultRouter.get('/answer-keys', listPublishedAnswerKeysController);
resultRouter.get('/answer-keys/:id', getAnswerKeyByIdController);

// Candidate Scores (history & active score)
resultRouter.get('/scores/my', requireAuth, getMyScoresController);
resultRouter.get('/scores/:applicationId', requireAuth, getScoreByApplicationController);

// Candidate Objections & Payments
resultRouter.post('/objections', requireAuth, submitObjectionController);
resultRouter.get('/objections/my', requireAuth, listMyObjectionsController);
resultRouter.post('/objections/:id/pay', requireAuth, payObjectionController);
