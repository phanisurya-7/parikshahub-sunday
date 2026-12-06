import { Request, Response } from 'express';
import {
  ApplicationForbiddenError,
  ApplicationNotFoundError,
  ApplicationSyncPreconditionError,
  applyForExam,
  DuplicateApplicationError,
  ExamNotFoundError,
  ExamNotOpenError,
  getCandidateApplicationById,
  listCandidateApplications,
  syncConfirmedApplication,
} from '../services/application.service';
import {
  applicationIdParamSchema,
  createApplicationSchema,
  syncApplicationBodySchema,
  syncApplicationParamSchema,
} from '../validators/application.validator';

/**
 * POST /api/applications
 * Creates a new DRAFT application for the authenticated candidate.
 */
export async function createApplicationController(req: Request, res: Response): Promise<void> {
  if (!req.candidateId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const parsed = createApplicationSchema.safeParse(req.body);
  if (!parsed.success) {
    const flattened = parsed.error.flatten();
    res.status(400).json({
      error: 'Validation failed',
      details: {
        ...flattened.fieldErrors,
        ...(flattened.formErrors.length > 0 ? { _errors: flattened.formErrors } : {}),
      },
    });
    return;
  }

  try {
    const application = await applyForExam(req.candidateId, parsed.data.examId);
    res.status(201).json({
      message: 'Application created successfully',
      application,
    });
  } catch (error) {
    if (error instanceof ExamNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof ExamNotOpenError) {
      res.status(400).json({ error: error.message });
      return;
    }
    if (error instanceof DuplicateApplicationError) {
      res.status(409).json({ error: error.message });
      return;
    }

    console.error('[application] Unexpected error creating application:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /api/applications/me
 * Lists only the logged-in candidate's applications.
 */
export async function listMyApplicationsController(req: Request, res: Response): Promise<void> {
  if (!req.candidateId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const applications = await listCandidateApplications(req.candidateId);
    res.status(200).json({ applications });
  } catch (error) {
    console.error('[application] Unexpected error listing applications:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /api/applications/:id
 * Retrieves an application only if it belongs to the logged-in candidate.
 */
export async function getApplicationByIdController(req: Request, res: Response): Promise<void> {
  if (!req.candidateId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const params = applicationIdParamSchema.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: params.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const application = await getCandidateApplicationById(req.candidateId, params.data.id);
    res.status(200).json({ application });
  } catch (error) {
    if (error instanceof ApplicationNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof ApplicationForbiddenError) {
      res.status(403).json({ error: error.message });
      return;
    }

    console.error('[application] Unexpected error fetching application:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * POST /api/applications/:applicationId/sync
 * Admin-only endpoint to emit ApplicationConfirmed.v1 via transactional outbox
 * for an already-CONFIRMED application with a successful payment.
 */
export async function syncApplicationController(req: Request, res: Response): Promise<void> {
  const params = syncApplicationParamSchema.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: params.error.flatten().fieldErrors,
    });
    return;
  }

  const hasBody =
    req.body !== undefined &&
    typeof req.body === 'object' &&
    req.body !== null &&
    Object.keys(req.body as Record<string, unknown>).length > 0;
  const parsedBody = syncApplicationBodySchema.safeParse(hasBody ? req.body : undefined);
  if (!parsedBody.success) {
    const flattened = parsedBody.error.flatten();
    res.status(400).json({
      error: 'Validation failed',
      details: {
        ...flattened.fieldErrors,
        ...(flattened.formErrors.length > 0 ? { _errors: flattened.formErrors } : {}),
      },
    });
    return;
  }

  try {
    const result = await syncConfirmedApplication(params.data.applicationId, parsedBody.data);
    res.status(200).json({
      message: 'Application synchronization event queued',
      ...result,
    });
  } catch (error) {
    if (error instanceof ApplicationNotFoundError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    if (error instanceof ApplicationSyncPreconditionError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }

    console.error('[application] Unexpected error synchronizing application:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}
