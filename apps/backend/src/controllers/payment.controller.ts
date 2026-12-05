import crypto from 'crypto';
import { Request, Response } from 'express';
import {
  ApplicationForbiddenError,
  ApplicationNotFoundError,
} from '../services/application.service';
import {
  ApplicationNotPayableError,
  DuplicatePaymentError,
  getCandidatePaymentById,
  initiatePayment,
  InvalidSignatureError,
  listCandidatePayments,
  MissingSignatureError,
  PaymentForbiddenError,
  PaymentNotFoundError,
  processSimulatedCallback,
  signCallbackPayload,
  verifyCallbackSignature,
  WebhookNotConfiguredError,
} from '../services/payment.service';
import {
  devSimulatePaymentSchema,
  initiatePaymentSchema,
  paymentIdParamSchema,
  simulateCallbackSchema,
} from '../validators/payment.validator';

/**
 * POST /api/payments/initiate
 * Initiates a simulated payment for the authenticated candidate's application.
 */
export async function initiatePaymentController(req: Request, res: Response): Promise<void> {
  if (!req.candidateId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const headerKey =
    typeof req.headers['idempotency-key'] === 'string'
      ? req.headers['idempotency-key']
      : undefined;

  const candidateBody =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? {
          ...req.body,
          ...(req.body.idempotencyKey === undefined && headerKey !== undefined
            ? { idempotencyKey: headerKey }
            : {}),
        }
      : req.body;

  const parsed = initiatePaymentSchema.safeParse(candidateBody);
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
    const { created, payment } = await initiatePayment(
      req.candidateId,
      parsed.data.applicationId,
      parsed.data.idempotencyKey
    );

    res.status(created ? 201 : 200).json({
      message: created ? 'Payment initiated successfully' : 'Existing payment returned (idempotent)',
      payment,
    });
  } catch (error) {
    if (error instanceof ApplicationNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof ApplicationForbiddenError) {
      res.status(403).json({ error: error.message });
      return;
    }
    if (error instanceof ApplicationNotPayableError) {
      res.status(400).json({ error: error.message });
      return;
    }
    if (error instanceof DuplicatePaymentError) {
      res.status(409).json({ error: error.message });
      return;
    }

    console.error('[payment] Unexpected error initiating payment:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /api/payments/me
 * Lists all payment records belonging to the authenticated candidate.
 */
export async function listMyPaymentsController(req: Request, res: Response): Promise<void> {
  if (!req.candidateId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const payments = await listCandidatePayments(req.candidateId);
    res.status(200).json({ payments });
  } catch (error) {
    console.error('[payment] Unexpected error listing payments:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /api/payments/:paymentId
 * Returns payment status and details only if the payment belongs to the authenticated candidate.
 */
export async function getPaymentByIdController(req: Request, res: Response): Promise<void> {
  if (!req.candidateId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const params = paymentIdParamSchema.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: params.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const payment = await getCandidatePaymentById(req.candidateId, params.data.paymentId);
    res.status(200).json({ payment });
  } catch (error) {
    if (error instanceof PaymentNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof PaymentForbiddenError) {
      res.status(403).json({ error: error.message });
      return;
    }

    console.error('[payment] Unexpected error fetching payment:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * POST /api/payments/simulate-callback
 * Verifies the simulated gateway HMAC signature and processes the callback idempotently.
 */
export async function simulateCallbackController(req: Request, res: Response): Promise<void> {
  const parsed = simulateCallbackSchema.safeParse(req.body);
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
    const signatureHeader =
      typeof req.headers['x-payment-signature'] === 'string'
        ? req.headers['x-payment-signature']
        : undefined;

    verifyCallbackSignature(parsed.data, signatureHeader);

    const result = await processSimulatedCallback(parsed.data);
    res.status(200).json(result);
  } catch (error) {
    if (error instanceof WebhookNotConfiguredError) {
      res.status(503).json({ error: error.message });
      return;
    }
    if (error instanceof MissingSignatureError) {
      res.status(401).json({ error: error.message });
      return;
    }
    if (error instanceof InvalidSignatureError) {
      res.status(403).json({ error: error.message });
      return;
    }
    if (error instanceof PaymentNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof DuplicatePaymentError) {
      res.status(409).json({ error: error.message });
      return;
    }

    console.error('[payment] Unexpected error processing callback:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * POST /api/payments/dev-simulate
 * Local-development-only helper for the frontend simulator UI.
 * Disabled in production; verifies candidate ownership, signs the payload
 * server-side with PAYMENT_WEBHOOK_SECRET, and delegates to the same
 * signature-verified callback service without ever exposing the secret.
 */
export async function devSimulatePaymentController(req: Request, res: Response): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    res.status(403).json({ error: 'Local payment simulator is disabled in production' });
    return;
  }

  if (!req.candidateId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const parsed = devSimulatePaymentSchema.safeParse(req.body);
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
    // Ensure the authenticated candidate owns this payment
    await getCandidatePaymentById(req.candidateId, parsed.data.paymentId);

    const gatewayTransactionId =
      parsed.data.outcome === 'TIMEOUT'
        ? undefined
        : `SIM-DEV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    const callbackPayload = {
      paymentId: parsed.data.paymentId,
      ...(gatewayTransactionId ? { gatewayTransactionId } : {}),
      outcome: parsed.data.outcome,
    };

    const serverSignature = signCallbackPayload(callbackPayload);
    verifyCallbackSignature(callbackPayload, serverSignature);

    const result = await processSimulatedCallback(callbackPayload);
    res.status(200).json(result);
  } catch (error) {
    if (error instanceof WebhookNotConfiguredError) {
      res.status(503).json({ error: error.message });
      return;
    }
    if (error instanceof PaymentNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof PaymentForbiddenError) {
      res.status(403).json({ error: error.message });
      return;
    }
    if (error instanceof DuplicatePaymentError) {
      res.status(409).json({ error: error.message });
      return;
    }

    console.error('[payment] Unexpected error in dev simulator:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}
