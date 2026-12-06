import { Request, Response } from 'express';
import {
  createExam,
  DuplicateExamCodeError,
  ExamNotFoundError,
  getExamById,
  listOpenExams,
  syncExamCatalog,
} from '../services/exam.service';
import { createExamSchema, examIdParamSchema } from '../validators/exam.validator';

/**
 * GET /api/exams
 * Lists currently open examinations with an active application window.
 */
export async function listOpenExamsController(_req: Request, res: Response): Promise<void> {
  try {
    const exams = await listOpenExams();
    res.status(200).json({ exams });
  } catch (error) {
    console.error('[exam] Unexpected error listing open exams:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /api/exams/:examId
 * Returns details for a single examination.
 */
export async function getExamByIdController(req: Request, res: Response): Promise<void> {
  const params = examIdParamSchema.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: params.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const exam = await getExamById(params.data.examId);
    if (!exam) {
      res.status(404).json({ error: 'Exam not found' });
      return;
    }

    res.status(200).json({ exam });
  } catch (error) {
    console.error('[exam] Unexpected error fetching exam:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * POST /api/exams
 * Admin-only endpoint to create a new examination.
 */
export async function createExamController(req: Request, res: Response): Promise<void> {
  const parsed = createExamSchema.safeParse(req.body);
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
    const exam = await createExam(parsed.data);
    res.status(201).json({
      message: 'Exam created successfully',
      exam,
    });
  } catch (error) {
    if (error instanceof DuplicateExamCodeError) {
      res.status(409).json({ error: error.message });
      return;
    }

    console.error('[exam] Unexpected error creating exam:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * POST /api/exams/:examId/sync
 * Admin-only endpoint to emit ExamCatalogUpserted.v1 for an existing examination via outbox.
 */
export async function syncExamController(req: Request, res: Response): Promise<void> {
  const params = examIdParamSchema.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: params.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await syncExamCatalog(params.data.examId);
    res.status(200).json({
      message: 'Exam synchronization event queued',
      ...result,
    });
  } catch (error) {
    if (error instanceof ExamNotFoundError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }

    console.error('[exam] Unexpected error synchronizing exam:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}
