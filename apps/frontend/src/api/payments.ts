import { apiRequest } from './client';
import {
  DevSimulatePaymentPayload,
  InitiatePaymentPayload,
  InitiatePaymentResponse,
  PaymentListResponse,
  SimulateCallbackResponse,
} from '../types/api';

export function fetchMyPayments(): Promise<PaymentListResponse> {
  return apiRequest<PaymentListResponse>('/api/payments/me');
}

export function initiatePayment(
  payload: InitiatePaymentPayload
): Promise<InitiatePaymentResponse> {
  return apiRequest<InitiatePaymentResponse>('/api/payments/initiate', {
    method: 'POST',
    body: {
      applicationId: payload.applicationId,
      idempotencyKey: payload.idempotencyKey,
    },
  });
}

export function simulateDevPaymentOutcome(
  payload: DevSimulatePaymentPayload
): Promise<SimulateCallbackResponse> {
  return apiRequest<SimulateCallbackResponse>('/api/payments/dev-simulate', {
    method: 'POST',
    body: payload,
  });
}
