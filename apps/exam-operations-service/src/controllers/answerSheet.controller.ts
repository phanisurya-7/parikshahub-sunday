import { Request, Response } from 'express';
import {
  AnswerSheetError,
  completeAnswerSheetUpload,
  getAnswerSheetUploadStatus,
  initiateAnswerSheetUpload,
  listAnswerSheetUploads,
  reviewQuarantinedUpload,
  uploadAnswerSheetChunk,
} from '../services/answerSheet.service';
import {
  chunkParamsSchema,
  initiateUploadSchema,
  listUploadsQuerySchema,
  quarantineReviewSchema,
  uploadChunkBodySchema,
  uploadParamsSchema,
} from '../validators/answerSheet.validator';

function sendValidationError(res: Response, flattened: { fieldErrors: unknown; formErrors: string[] }) {
  res.status(400).json({
    error: 'Validation failed',
    details: {
      ...(flattened.fieldErrors as Record<string, unknown>),
      ...(flattened.formErrors.length > 0 ? { _errors: flattened.formErrors } : {}),
    },
  });
}

function handleControllerError(res: Response, error: unknown, context: string) {
  if (error instanceof AnswerSheetError) {
    res.status(error.statusCode).json({
      error: error.message,
      ...(error.details ?? {}),
    });
    return;
  }

  console.error(`[exam-operations-service] ${context}:`, error);
  res.status(500).json({ error: 'Internal server error' });
}

export async function initiateUploadController(req: Request, res: Response): Promise<void> {
  const parsed = initiateUploadSchema.safeParse(req.body);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const result = await initiateAnswerSheetUpload(parsed.data);
    res.status(result.resumed ? 200 : 201).json(result);
  } catch (error) {
    handleControllerError(res, error, 'Error initiating answer-sheet upload');
  }
}

export async function uploadChunkController(req: Request, res: Response): Promise<void> {
  const paramsParsed = chunkParamsSchema.safeParse(req.params);
  if (!paramsParsed.success) {
    sendValidationError(res, paramsParsed.error.flatten());
    return;
  }

  const bodyParsed = uploadChunkBodySchema.safeParse(req.body);
  if (!bodyParsed.success) {
    sendValidationError(res, bodyParsed.error.flatten());
    return;
  }

  try {
    const result = await uploadAnswerSheetChunk(
      paramsParsed.data.uploadId,
      paramsParsed.data.chunkIndex,
      bodyParsed.data
    );
    res.status(200).json(result);
  } catch (error) {
    handleControllerError(res, error, 'Error uploading answer-sheet chunk');
  }
}

export async function completeUploadController(req: Request, res: Response): Promise<void> {
  const paramsParsed = uploadParamsSchema.safeParse(req.params);
  if (!paramsParsed.success) {
    sendValidationError(res, paramsParsed.error.flatten());
    return;
  }

  try {
    const result = await completeAnswerSheetUpload(paramsParsed.data.uploadId);
    res.status(200).json({
      message: result.idempotent
        ? 'Answer sheet upload already completed'
        : 'Answer sheet upload completed and queued for scoring',
      ...result,
    });
  } catch (error) {
    handleControllerError(res, error, 'Error completing answer-sheet upload');
  }
}

export async function getUploadStatusController(req: Request, res: Response): Promise<void> {
  const paramsParsed = uploadParamsSchema.safeParse(req.params);
  if (!paramsParsed.success) {
    sendValidationError(res, paramsParsed.error.flatten());
    return;
  }

  try {
    const result = await getAnswerSheetUploadStatus(paramsParsed.data.uploadId);
    res.status(200).json(result);
  } catch (error) {
    handleControllerError(res, error, 'Error getting answer-sheet upload status');
  }
}

export async function listUploadsController(req: Request, res: Response): Promise<void> {
  const parsed = listUploadsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const uploads = await listAnswerSheetUploads(parsed.data);
    res.status(200).json({ uploads });
  } catch (error) {
    handleControllerError(res, error, 'Error listing answer-sheet uploads');
  }
}

export async function reviewQuarantineController(req: Request, res: Response): Promise<void> {
  const paramsParsed = uploadParamsSchema.safeParse(req.params);
  if (!paramsParsed.success) {
    sendValidationError(res, paramsParsed.error.flatten());
    return;
  }

  const bodyParsed = quarantineReviewSchema.safeParse(req.body);
  if (!bodyParsed.success) {
    sendValidationError(res, bodyParsed.error.flatten());
    return;
  }

  try {
    const upload = await reviewQuarantinedUpload(paramsParsed.data.uploadId, bodyParsed.data);
    res.status(200).json({ message: 'Quarantine review recorded', upload });
  } catch (error) {
    handleControllerError(res, error, 'Error reviewing quarantined upload');
  }
}
