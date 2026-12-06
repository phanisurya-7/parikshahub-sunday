import { Request, Response } from 'express';
import {
  listAdminNotifications,
  listCandidateNotifications,
  listDeadLetterNotifications,
  NotificationServiceError,
  retryDeadLetterNotification,
} from '../services/notification.service';
import {
  listAdminNotificationsQuerySchema,
  listDeadLettersQuerySchema,
  retryDeadLetterBodySchema,
  uuidParamSchema,
} from '../validators/notification.validator';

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
  if (error instanceof NotificationServiceError) {
    res.status(error.statusCode).json({
      error: error.message,
      ...(error.details ?? {}),
    });
    return;
  }

  console.error(`[notification-service] ${context}:`, error);
  res.status(500).json({ error: 'Internal server error' });
}

export async function listMyNotificationsController(
  req: Request,
  res: Response
): Promise<void> {
  try {
    const notifications = await listCandidateNotifications(req.candidateId!);
    res.status(200).json({ notifications });
  } catch (error) {
    handleError(res, error, 'Error listing candidate notifications');
  }
}

export async function listAdminNotificationsController(
  req: Request,
  res: Response
): Promise<void> {
  const parsed = listAdminNotificationsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const notifications = await listAdminNotifications(parsed.data);
    res.status(200).json({ notifications });
  } catch (error) {
    handleError(res, error, 'Error listing admin notifications');
  }
}

export async function listDeadLettersController(
  req: Request,
  res: Response
): Promise<void> {
  const parsed = listDeadLettersQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendValidationError(res, parsed.error.flatten());
    return;
  }

  try {
    const deadLetters = await listDeadLetterNotifications(parsed.data.onlyUnresolved);
    res.status(200).json({ deadLetters });
  } catch (error) {
    handleError(res, error, 'Error listing dead-letter notifications');
  }
}

export async function retryDeadLetterController(
  req: Request,
  res: Response
): Promise<void> {
  const params = uuidParamSchema.safeParse(req.params);
  if (!params.success) {
    sendValidationError(res, params.error.flatten());
    return;
  }

  const body = retryDeadLetterBodySchema.safeParse(req.body ?? {});
  if (!body.success) {
    sendValidationError(res, body.error.flatten());
    return;
  }

  try {
    const adminActorId =
      typeof req.headers['x-admin-actor'] === 'string' && req.headers['x-admin-actor'].trim()
        ? req.headers['x-admin-actor'].trim()
        : 'admin';

    const result = await retryDeadLetterNotification(params.data.id, adminActorId, {
      overrideRecipientAddress: body.data.overrideRecipientAddress,
    });
    res.status(200).json({
      message: 'Dead-letter notification retry executed',
      ...result,
    });
  } catch (error) {
    handleError(res, error, 'Error retrying dead-letter notification');
  }
}
