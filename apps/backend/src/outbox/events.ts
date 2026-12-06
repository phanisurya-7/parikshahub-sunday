import { createEventEnvelope, EVENT_TYPES } from '../config/contracts';

export interface ApplicationConfirmedEventInput {
  applicationId: string;
  applicationNumber: string;
  candidateId: string;
  examId: string;
  paymentId: string;
  gatewayTransactionId: string | null;
  candidate: {
    fullName: string;
    dateOfBirth: Date;
    email?: string | null;
    phone?: string | null;
  };
  confirmedAt: Date;
}

/**
 * Builds an ApplicationConfirmed.v1 domain event envelope matching the shared contract.
 */
export function buildApplicationConfirmedEvent(input: ApplicationConfirmedEventInput) {
  return createEventEnvelope({
    eventType: EVENT_TYPES.APPLICATION_CONFIRMED,
    aggregateId: input.applicationId,
    payload: {
      applicationId: input.applicationId,
      applicationNumber: input.applicationNumber,
      candidateId: input.candidateId,
      examId: input.examId,
      paymentId: input.paymentId,
      gatewayTransactionId: input.gatewayTransactionId ?? null,
      candidateSnapshot: {
        fullName: input.candidate.fullName,
        dateOfBirth: input.candidate.dateOfBirth.toISOString().slice(0, 10),
        ...(input.candidate.email ? { email: input.candidate.email } : {}),
        ...(input.candidate.phone ? { phone: input.candidate.phone } : {}),
      },
      confirmedAt: input.confirmedAt.toISOString(),
    },
  });
}
