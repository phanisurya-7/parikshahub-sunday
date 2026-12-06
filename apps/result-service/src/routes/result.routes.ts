import { Router } from 'express';
import {
  configurePublicationController,
  correctPublishedResultController,
  createAnswerKeyController,
  getAnswerKeyByIdController,
  getMyPublishedResultsController,
  getMyScoresController,
  getPublicationEligibilityController,
  getPublicationHistoryController,
  getPublishedMeritListController,
  getPublishedResultByAppController,
  getScoreByApplicationController,
  listAdminObjectionsController,
  listAllAnswerKeysAdminController,
  listMyObjectionsController,
  listPublishedAnswerKeysController,
  listScoresAdminController,
  listScoringJobsAdminController,
  payObjectionController,
  publishAnswerKeyController,
  publishResultsController,
  rebuildProjectionsController,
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

// Admin Result Publication, Corrections & Projection Rebuild (Phase I)
resultRouter.post('/publications/configure', requireAdmin, configurePublicationController);
resultRouter.get('/publications/:examId/eligibility', requireAdmin, getPublicationEligibilityController);
resultRouter.post('/publications/publish', requireAdmin, publishResultsController);
resultRouter.post('/publications/:examId/correct', requireAdmin, correctPublishedResultController);
resultRouter.get('/publications/:examId/history', requireAdmin, getPublicationHistoryController);
resultRouter.post('/admin/projections/rebuild', requireAdmin, rebuildProjectionsController);

// Public / Authenticated Published Answer Keys & Merit List Read Model
resultRouter.get('/answer-keys', listPublishedAnswerKeysController);
resultRouter.get('/answer-keys/:id', getAnswerKeyByIdController);
resultRouter.get('/merit-list/:examId', getPublishedMeritListController);

// Candidate Published Results & Score History (reads independent of scoring worker)
resultRouter.get('/published/my', requireAuth, getMyPublishedResultsController);
resultRouter.get('/published/:applicationId', requireAuth, getPublishedResultByAppController);
resultRouter.get('/scores/my', requireAuth, getMyScoresController);
resultRouter.get('/scores/:applicationId', requireAuth, getScoreByApplicationController);

// Candidate Objections & Payments
resultRouter.post('/objections', requireAuth, submitObjectionController);
resultRouter.get('/objections/my', requireAuth, listMyObjectionsController);
resultRouter.post('/objections/:id/pay', requireAuth, payObjectionController);
