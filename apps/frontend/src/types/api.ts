export interface ServiceHealth {
  status: 'up' | 'down';
  detail?: string;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  project: string;
  timestamp: string;
  services: {
    backend: ServiceHealth;
    postgres: ServiceHealth;
    redis: ServiceHealth;
    minio: ServiceHealth;
  };
}

export interface CandidateProfile {
  id: string;
  fullName: string;
  email: string;
  dateOfBirth: string;
  phone: string;
  createdAt: string;
  updatedAt: string;
}

export interface RegisterCandidatePayload {
  fullName: string;
  email: string;
  password: string;
  dateOfBirth: string;
  phone: string;
}

export interface RegisterCandidateResponse {
  message: string;
  candidate: CandidateProfile;
}

export interface LoginCandidatePayload {
  email: string;
  password: string;
}

export interface LoginCandidateResponse {
  message: string;
  candidate: CandidateProfile;
}

export interface GetCurrentCandidateResponse {
  candidate: CandidateProfile;
}

export interface LogoutResponse {
  message: string;
}

export type ExamStatus = 'DRAFT' | 'OPEN' | 'CLOSED' | 'ARCHIVED';

export interface ExamItem {
  id: string;
  examCode: string;
  title: string;
  description: string | null;
  applicationStartDate: string;
  applicationEndDate: string;
  applicationFee: string;
  status: ExamStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ExamListResponse {
  exams: ExamItem[];
}

export interface ExamDetailResponse {
  exam: ExamItem;
}

export interface CreateApplicationPayload {
  examId: string;
}

export interface CreateApplicationResponse {
  message: string;
  application: ApplicationItem;
}

export interface UpdateCandidateProfilePayload {
  fullName?: string;
  phone?: string;
  dateOfBirth?: string;
}

export interface UpdateCandidateProfileResponse {
  message: string;
  candidate: CandidateProfile;
}

export type PaymentStatus = 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED' | 'REFUNDED';

export type PaymentOutcome = 'SUCCESS' | 'FAILED' | 'TIMEOUT';

export interface PaymentTransitionItem {
  id: string;
  fromStatus: PaymentStatus | null;
  toStatus: PaymentStatus;
  eventType: string;
  gatewayTransactionId: string | null;
  note: string | null;
  createdAt: string;
}

export interface PaymentApplicationSummary {
  id: string;
  candidateId: string;
  examId: string;
  applicationNumber: string;
  status: ApplicationStatus;
  exam: {
    id: string;
    examCode: string;
    title: string;
    applicationFee: string;
  };
}

export interface PaymentItem {
  id: string;
  applicationId: string;
  amount: string;
  status: PaymentStatus;
  gatewayTransactionId: string | null;
  idempotencyKey: string;
  statusNote: string | null;
  createdAt: string;
  updatedAt: string;
  application: PaymentApplicationSummary;
  transitions: PaymentTransitionItem[];
}

export interface PaymentListResponse {
  payments: PaymentItem[];
}

export interface InitiatePaymentPayload {
  applicationId: string;
  idempotencyKey: string;
}

export interface InitiatePaymentResponse {
  message: string;
  payment: PaymentItem;
}

export interface DevSimulatePaymentPayload {
  paymentId: string;
  outcome: PaymentOutcome;
}

export interface SimulateCallbackResponse {
  idempotent: boolean;
  ignored: boolean;
  message: string;
  payment: PaymentItem;
}

export type ApplicationStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'PAYMENT_PENDING'
  | 'CONFIRMED'
  | 'REJECTED'
  | 'CANCELLED';

export interface ExamSummary {
  id: string;
  examCode: string;
  title: string;
  applicationStartDate: string;
  applicationEndDate: string;
  applicationFee: string;
  status: ExamStatus;
}

export interface ApplicationItem {
  id: string;
  candidateId: string;
  examId: string;
  applicationNumber: string;
  status: ApplicationStatus;
  createdAt: string;
  updatedAt: string;
  exam: ExamSummary;
}

export interface ApplicationListResponse {
  applications: ApplicationItem[];
}

export type AdmitCardStatus = 'ISSUED' | 'REVOKED';

export interface AdmitCardCentreSummary {
  centreCode: string;
  name: string;
  district: string;
}

export interface AdmitCardMeta {
  id: string;
  applicationId: string;
  examId: string;
  version: number;
  status: AdmitCardStatus;
  checksumSha256: string;
  issuedAt: string | null;
  rollNumber: string;
  seatNumber: number;
  centre: AdmitCardCentreSummary;
  downloadPath: string;
}

export interface AdmitCardMetaResponse {
  admitCard: AdmitCardMeta;
}

export interface ApiErrorBody {
  error?: string;
  details?: Record<string, string[]>;
}
