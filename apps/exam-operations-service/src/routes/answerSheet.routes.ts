import { Router } from 'express';
import {
  completeUploadController,
  getUploadStatusController,
  initiateUploadController,
  listUploadsController,
  reviewQuarantineController,
  uploadChunkController,
} from '../controllers/answerSheet.controller';
import { requireAdmin } from '../middlewares/auth.middleware';

export const answerSheetRouter = Router();

answerSheetRouter.use(requireAdmin);

answerSheetRouter.post('/initiate', initiateUploadController);
answerSheetRouter.get('/', listUploadsController);
answerSheetRouter.get('/:uploadId', getUploadStatusController);
answerSheetRouter.put('/:uploadId/chunks/:chunkIndex', uploadChunkController);
answerSheetRouter.post('/:uploadId/complete', completeUploadController);
answerSheetRouter.post('/:uploadId/quarantine-review', reviewQuarantineController);
