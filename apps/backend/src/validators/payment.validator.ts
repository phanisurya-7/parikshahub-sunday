import { z } from 'zod';

// Strict object: candidate can only supply applicationId (and optional idempotencyKey).
// Any client-supplied amount or status is rejected.
export const initiatePaymentSchema = z.strictObject({
  applicationId: z.string('applicationId is required').uuid('applicationId must be a valid UUID'),
  idempotencyKey: z
    .string()
    .trim()
    .min(8, 'idempotencyKey must be at least 8 characters')
    .max(120, 'idempotencyKey must be at most 120 characters')
    .optional(),
});

export type InitiatePaymentInput = z.infer<typeof initiatePaymentSchema>;

export const paymentIdParamSchema = z.object({
  paymentId: z.string().uuid('Invalid paymentId'),
});

export const simulateCallbackSchema = z
  .strictObject({
    paymentId: z.string('paymentId is required').uuid('paymentId must be a valid UUID'),
    gatewayTransactionId: z
      .string()
      .trim()
      .min(3, 'gatewayTransactionId must be at least 3 characters')
      .max(120, 'gatewayTransactionId must be at most 120 characters')
      .optional(),
    outcome: z.enum(['SUCCESS', 'FAILED', 'TIMEOUT']),
  })
  .refine(
    (data) => data.outcome !== 'SUCCESS' || Boolean(data.gatewayTransactionId),
    {
      message: 'gatewayTransactionId is required when outcome is SUCCESS',
      path: ['gatewayTransactionId'],
    }
  );

export type SimulateCallbackInput = z.infer<typeof simulateCallbackSchema>;

export const devSimulatePaymentSchema = z.strictObject({
  paymentId: z.string('paymentId is required').uuid('paymentId must be a valid UUID'),
  outcome: z.enum(['SUCCESS', 'FAILED', 'TIMEOUT']),
});

export type DevSimulatePaymentInput = z.infer<typeof devSimulatePaymentSchema>;
