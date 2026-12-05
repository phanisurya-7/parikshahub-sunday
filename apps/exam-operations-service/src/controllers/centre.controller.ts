import { Request, Response } from 'express';
import {
  createCentre,
  DuplicateCentreCodeError,
  listCentres,
} from '../services/centre.service';
import { createCentreSchema, listCentresQuerySchema } from '../validators/centre.validator';

/**
 * POST /api/ops/centres
 * Admin-only endpoint to create a new examination centre in exam_ops_db.
 */
export async function createCentreController(req: Request, res: Response): Promise<void> {
  const parsed = createCentreSchema.safeParse(req.body);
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
    const centre = await createCentre(parsed.data);
    res.status(201).json({
      message: 'Exam centre created successfully',
      centre,
    });
  } catch (error) {
    if (error instanceof DuplicateCentreCodeError) {
      res.status(409).json({ error: error.message });
      return;
    }

    console.error('[exam-operations-service] Unexpected error creating centre:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /api/ops/centres
 * Lists examination centres with optional district and isActive query filters.
 */
export async function listCentresController(req: Request, res: Response): Promise<void> {
  const parsed = listCentresQuerySchema.safeParse(req.query);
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
    const centres = await listCentres(parsed.data);
    res.status(200).json({ centres });
  } catch (error) {
    console.error('[exam-operations-service] Unexpected error listing centres:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}
