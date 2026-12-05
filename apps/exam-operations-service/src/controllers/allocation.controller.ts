import { Request, Response } from 'express';
import {
  AllocationConflictError,
  InsufficientCentreCapacityError,
  runCentreAllocation,
} from '../services/allocation.service';
import { runAllocationsSchema } from '../validators/allocation.validator';

/**
 * POST /api/ops/allocations/run
 * Admin-only endpoint to deterministically allocate confirmed applications across active centres.
 */
export async function runAllocationsController(req: Request, res: Response): Promise<void> {
  const parsed = runAllocationsSchema.safeParse(req.body);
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
    const result = await runCentreAllocation(parsed.data);
    const statusCode = result.summary.created > 0 ? 201 : 200;

    res.status(statusCode).json({
      message:
        result.summary.created > 0
          ? 'Centre allocation completed'
          : 'All requested applications already have existing allocations',
      ...result,
    });
  } catch (error) {
    if (error instanceof InsufficientCentreCapacityError) {
      res.status(409).json({ error: error.message });
      return;
    }
    if (error instanceof AllocationConflictError) {
      res.status(409).json({ error: error.message });
      return;
    }

    console.error('[exam-operations-service] Unexpected error running allocations:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}
