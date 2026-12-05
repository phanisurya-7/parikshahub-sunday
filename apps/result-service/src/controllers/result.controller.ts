import { Request, Response } from 'express';
import { AnswerKeyStatus } from '../../generated/prisma';
import {
  createAnswerKeyDraft,
  getAnswerKeyById,
  listAnswerKeys,
  publishAnswerKeyVersion,
  reviseAnswerKeyVersion,
  triggerExamRescoring,
} from '../services/answerKey.service';
import {
  listAdminObjections,
  listCandidateObjections,
  payObjectionFee,
  reviewObjection,
  submitObjection,
} from '../services/objection.service';
import {
  getCandidateScoreHistory,
  listAdminScores,
  listMyScores,
  listScoringJobs,
  ResultServiceError,
} from '../services/scoring.service';
import {
  applicationIdParamSchema,
  createAnswerKeySchema,
  createObjectionSchema,
  listAnswerKeysQuerySchema,
  listObjectionsQuerySchema,
  listScoresAdminQuerySchema,
  listScoringJobsQuerySchema,
  payObjectionSchema,
  rescoreExamSchema,
  reviewObjectionSchema,
  reviseAnswerKeySchema,
  uuidParamSchema,
} from '../validators/result.validator';

function sendValidationError(
  res: Response,
  flattened: { fieldErrors: unknown; formErrors: string[] }
) {
  res.status(400).json({
    error: 'Validation failed',
    details: {
      ...(flattened.fieldErrors as Record<string, unknown>),
      ...(flattened.formErrors.length > 0 ? { _errors: flattened.formErrors } : {}),
    },
  });
}

function handleError(res: Response, error: unknown, context: string) {
  if (error instanceof ResultServiceError) {
    res.status(error.statusCode).json({
      error: error.message,
      ...(error.details ?? {}),
    });
    return;
  }

  console.error(`[result-service] ${context}:`, error);
  res.status(500).json({ error: 'Internal server error' });
}

export async function createAnswerKeyController(req: Request, res: Response): Promise<void> {
  const parsed = createAnswerKeySchema.safeParse(req.body);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const answerKey = await createAnswerKeyDraft(parsed.data);
    res.status(201).json({
      message: 'Draft answer key version created',
      answerKey,
    });
  } catch (error) {
    handleError(res, error, 'Error creating answer key draft');
  }
}

export async function publishAnswerKeyController(req: Request, res: Response): Promise<void> {
  const params = uuidParamSchema.safeParse(req.params);
  if (!params.success) {
    sendValidationError(res, params.error.flatten());
    return;
  }

  try {
    const result = await publishAnswerKeyVersion(params.data.id);
    res.status(200).json({
      message: result.alreadyPublished
        ? 'Answer key version already published'
        : 'Answer key version published and scoring queued',
      ...result,
    });
  } catch (error) {
    handleError(res, error, 'Error publishing answer key');
  }
}

export async function reviseAnswerKeyController(req: Request, res: Response): Promise<void> {
  const params = uuidParamSchema.safeParse(req.params);
  if (!params.success) {
    sendValidationError(res, params.error.flatten());
    return;
  }

  const body = reviseAnswerKeySchema.safeParse(req.body);
  if (!body.success) {
    sendValidationError(res, body.error.flatten());
    return;
  }

  try {
    const result = await reviseAnswerKeyVersion(params.data.id, body.data);
    res.status(201).json({
      message: result.published
        ? 'Revised answer key published and rescoring triggered'
        : 'Revised answer key draft created',
      ...result,
    });
  } catch (error) {
    handleError(res, error, 'Error revising answer key');
  }
}

export async function triggerRescoreController(req: Request, res: Response): Promise<void> {
  const parsed = rescoreExamSchema.safeParse(req.body);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const result = await triggerExamRescoring(parsed.data);
    res.status(202).json({
      message: 'Rescoring jobs queued',
      ...result,
    });
  } catch (error) {
    handleError(res, error, 'Error triggering exam rescore');
  }
}

export async function listPublishedAnswerKeysController(
  req: Request,
  res: Response
): Promise<void> {
  const parsed = listAnswerKeysQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const answerKeys = await listAnswerKeys({
      examId: parsed.data.examId,
      onlyPublished: true,
    });
    res.status(200).json({ answerKeys });
  } catch (error) {
    handleError(res, error, 'Error listing published answer keys');
  }
}

export async function listAllAnswerKeysAdminController(
  req: Request,
  res: Response
): Promise<void> {
  const parsed = listAnswerKeysQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const answerKeys = await listAnswerKeys({
      examId: parsed.data.examId,
      onlyPublished: false,
    });
    res.status(200).json({ answerKeys });
  } catch (error) {
    handleError(res, error, 'Error listing all answer keys');
  }
}

export async function getAnswerKeyByIdController(req: Request, res: Response): Promise<void> {
  const params = uuidParamSchema.safeParse(req.params);
  if (!params.success) {
    sendValidationError(res, params.error.flatten());
    return;
  }

  try {
    const key = await getAnswerKeyById(params.data.id);
    if (key.status === AnswerKeyStatus.DRAFT && !req.headers['x-admin-api-key']) {
      res.status(404).json({ error: 'Published answer key version not found' });
      return;
    }
    res.status(200).json({ answerKey: key });
  } catch (error) {
    handleError(res, error, 'Error fetching answer key version');
  }
}

export async function getMyScoresController(req: Request, res: Response): Promise<void> {
  try {
    const scores = await listMyScores(req.candidateId!);
    res.status(200).json({ scores });
  } catch (error) {
    handleError(res, error, 'Error fetching candidate scores');
  }
}

export async function getScoreByApplicationController(
  req: Request,
  res: Response
): Promise<void> {
  const params = applicationIdParamSchema.safeParse(req.params);
  if (!params.success) {
    sendValidationError(res, params.error.flatten());
    return;
  }

  try {
    const result = await getCandidateScoreHistory(req.candidateId!, params.data.applicationId);
    res.status(200).json(result);
  } catch (error) {
    handleError(res, error, 'Error fetching score history');
  }
}

export async function listScoresAdminController(req: Request, res: Response): Promise<void> {
  const parsed = listScoresAdminQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const scores = await listAdminScores(parsed.data);
    res.status(200).json({ scores });
  } catch (error) {
    handleError(res, error, 'Error listing scores');
  }
}

export async function listScoringJobsAdminController(req: Request, res: Response): Promise<void> {
  const parsed = listScoringJobsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const jobs = await listScoringJobs(parsed.data);
    res.status(200).json({ jobs });
  } catch (error) {
    handleError(res, error, 'Error listing scoring jobs');
  }
}

export async function submitObjectionController(req: Request, res: Response): Promise<void> {
  const parsed = createObjectionSchema.safeParse(req.body);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const objection = await submitObjection(req.candidateId!, parsed.data);
    res.status(201).json({
      message: 'Objection submitted successfully',
      objection,
    });
  } catch (error) {
    handleError(res, error, 'Error submitting objection');
  }
}

export async function payObjectionController(req: Request, res: Response): Promise<void> {
  const params = uuidParamSchema.safeParse(req.params);
  if (!params.success) {
    sendValidationError(res, params.error.flatten());
    return;
  }

  const body = payObjectionSchema.safeParse(req.body ?? {});
  if (!body.success) {
    sendValidationError(res, body.error.flatten());
    return;
  }

  try {
    const result = await payObjectionFee(req.candidateId!, params.data.id, body.data);
    res.status(200).json({
      message: result.idempotent
        ? 'Objection payment already recorded'
        : 'Objection fee paid successfully',
      ...result,
    });
  } catch (error) {
    handleError(res, error, 'Error paying objection fee');
  }
}

export async function reviewObjectionController(req: Request, res: Response): Promise<void> {
  const params = uuidParamSchema.safeParse(req.params);
  if (!params.success) {
    sendValidationError(res, params.error.flatten());
    return;
  }

  const body = reviewObjectionSchema.safeParse(req.body);
  if (!body.success) {
    sendValidationError(res, body.error.flatten());
    return;
  }

  try {
    const adminActorId =
      typeof req.headers['x-admin-actor'] === 'string' && req.headers['x-admin-actor'].trim()
        ? req.headers['x-admin-actor'].trim()
        : 'admin';

    const result = await reviewObjection(adminActorId, params.data.id, body.data);
    res.status(200).json({
      message: 'Objection review completed',
      ...result,
    });
  } catch (error) {
    handleError(res, error, 'Error reviewing objection');
  }
}

export async function listMyObjectionsController(req: Request, res: Response): Promise<void> {
  const parsed = listObjectionsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const objections = await listCandidateObjections(req.candidateId!, parsed.data.examId);
    res.status(200).json({ objections });
  } catch (error) {
    handleError(res, error, 'Error listing candidate objections');
  }
}

export async function listAdminObjectionsController(req: Request, res: Response): Promise<void> {
  const parsed = listObjectionsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const objections = await listAdminObjections(parsed.data);
    res.status(200).json({ objections });
  } catch (error) {
    handleError(res, error, 'Error listing objections for admin');
  }
}
