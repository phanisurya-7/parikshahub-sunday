import { ApplicationStatus, ExamItem, ExamStatus, PaymentStatus } from '../types/api';
import { BadgeVariant } from '../components/ui/Badge';

export interface ExamWindowInfo {
  isOpen: boolean;
  label: string;
  reason: string;
}

/**
 * Evaluates whether an exam's application window is currently open based on
 * backend status and start/end timestamps.
 */
export function getExamWindowInfo(exam: ExamItem, now = new Date()): ExamWindowInfo {
  if (exam.status !== 'OPEN') {
    return {
      isOpen: false,
      label: `Closed (${exam.status})`,
      reason: `This examination is currently ${exam.status} and not accepting applications.`,
    };
  }

  const start = new Date(exam.applicationStartDate);
  const end = new Date(exam.applicationEndDate);

  if (now < start) {
    return {
      isOpen: false,
      label: 'Window Not Started',
      reason: `Applications open on ${start.toLocaleDateString()}.`,
    };
  }

  if (now >= end) {
    return {
      isOpen: false,
      label: 'Window Closed',
      reason: `The application deadline (${end.toLocaleDateString()}) has passed.`,
    };
  }

  return {
    isOpen: true,
    label: 'Window Open',
    reason: 'Accepting online candidate applications.',
  };
}

export function getApplicationBadgeVariant(status: ApplicationStatus): BadgeVariant {
  switch (status) {
    case 'CONFIRMED':
      return 'success';
    case 'PAYMENT_PENDING':
    case 'SUBMITTED':
      return 'warning';
    case 'REJECTED':
    case 'CANCELLED':
      return 'danger';
    case 'DRAFT':
    default:
      return 'neutral';
  }
}

export function formatApplicationStatus(status: ApplicationStatus): string {
  return status.replace(/_/g, ' ');
}

export function getExamBadgeVariant(status: ExamStatus): BadgeVariant {
  switch (status) {
    case 'OPEN':
      return 'success';
    case 'DRAFT':
      return 'warning';
    case 'CLOSED':
      return 'danger';
    case 'ARCHIVED':
    default:
      return 'neutral';
  }
}

export function getPaymentBadgeVariant(status: PaymentStatus): BadgeVariant {
  switch (status) {
    case 'SUCCESS':
      return 'success';
    case 'PENDING':
    case 'PROCESSING':
      return 'warning';
    case 'FAILED':
      return 'danger';
    case 'REFUNDED':
      return 'info';
    default:
      return 'neutral';
  }
}
