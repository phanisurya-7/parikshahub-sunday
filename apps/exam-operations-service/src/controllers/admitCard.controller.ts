import { Request, Response } from 'express';
import {
  AdmitCardForbiddenError,
  AdmitCardIntegrityError,
  AdmitCardNotFoundError,
  AdmitCardPrerequisiteError,
  downloadCandidateAdmitCardPdf,
  enqueueBulkAdmitCardGeneration,
  enqueuePriorityRegeneration,
  getCandidateIssuedAdmitCard,
  listAdmitCardJobs,
} from '../admitCards/service';
import {
  applicationIdParamSchema,
  bulkAdmitCardSchema,
  listAdmitCardJobsQuerySchema,
  regenerateAdmitCardSchema,
} from '../validators/admitCard.validator';

/**
 * POST /api/ops/admit-cards/generate
 * Admin endpoint to enqueue normal-priority bulk admit card generation jobs.
 */
export async function bulkGenerateAdmitCardsController(
  req: Request,
  res: Response
): Promise<void> {
  const parsed = bulkAdmitCardSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await enqueueBulkAdmitCardGeneration(parsed.data.examId);
    res.status(202).json({
      message: 'Admit card generation jobs queued',
      ...result,
    });
  } catch (error) {
    if (error instanceof AdmitCardPrerequisiteError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }

    console.error('[exam-operations-service] Bulk admit card generation failed:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * POST /api/ops/admit-cards/regenerate
 * Admin endpoint to enqueue high-priority admit card regeneration for one candidate.
 */
export async function regenerateAdmitCardController(
  req: Request,
  res: Response
): Promise<void> {
  const parsed = regenerateAdmitCardSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const job = await enqueuePriorityRegeneration(parsed.data);
    res.status(202).json({
      message: 'Priority admit card regeneration job queued',
      job,
    });
  } catch (error) {
    if (error instanceof AdmitCardPrerequisiteError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }

    console.error('[exam-operations-service] Priority admit card regeneration failed:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /api/ops/admit-cards/jobs
 * Admin endpoint to inspect admit card job states (queued, processing, issued, failed).
 */
export async function listAdmitCardJobsController(req: Request, res: Response): Promise<void> {
  const parsed = listAdmitCardJobsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await listAdmitCardJobs(parsed.data);
    res.status(200).json(result);
  } catch (error) {
    console.error('[exam-operations-service] Failed to list admit card jobs:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /api/ops/admit-cards/:applicationId
 * Authenticated candidate metadata check for their issued admit card (never exposes S3 URLs/keys).
 */
export async function getCandidateAdmitCardMetaController(
  req: Request,
  res: Response
): Promise<void> {
  const params = applicationIdParamSchema.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: params.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const { card, allocation } = await getCandidateIssuedAdmitCard(
      req.candidateId!,
      params.data.applicationId
    );
    res.status(200).json({
      admitCard: {
        id: card.id,
        applicationId: card.applicationId,
        examId: card.examId,
        version: card.version,
        status: card.status,
        checksumSha256: card.checksumSha256,
        issuedAt: card.issuedAt,
        rollNumber: allocation.rollNumber,
        seatNumber: allocation.seatNumber,
        centre: allocation.centre,
        downloadPath: `/api/ops/admit-cards/${card.applicationId}/download`,
      },
    });
  } catch (error) {
    if (error instanceof AdmitCardForbiddenError || error instanceof AdmitCardNotFoundError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    console.error('[exam-operations-service] Failed to fetch admit card metadata:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /api/ops/admit-cards/:applicationId/download
 * Authenticated candidate endpoint streaming the verified PDF directly from Silo via gateway.
 */
export async function downloadCandidateAdmitCardController(
  req: Request,
  res: Response
): Promise<void> {
  const params = applicationIdParamSchema.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: params.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const { buffer, filename, checksumSha256, version } = await downloadCandidateAdmitCardPdf(
      req.candidateId!,
      params.data.applicationId
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('ETag', `"${checksumSha256}"`);
    res.setHeader('X-Admit-Card-Version', String(version));
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).send(buffer);
  } catch (error) {
    if (error instanceof AdmitCardForbiddenError || error instanceof AdmitCardNotFoundError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    if (error instanceof AdmitCardIntegrityError) {
      console.error('[exam-operations-service] Admit card integrity failure:', error);
      res.status(500).json({ error: error.message });
      return;
    }
    console.error('[exam-operations-service] Failed to stream admit card PDF:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}
