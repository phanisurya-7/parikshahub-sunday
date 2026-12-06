/**
 * Canonical BullMQ queue names used across ParikshaHub services and workers.
 */
export const QUEUE_NAMES = {
  EXAM_OPS_EVENTS: 'exam-ops.events',
  RESULT_EVENTS: 'result.events',
  ADMIT_CARD_JOBS: 'admit-card.jobs',
  SCORING_JOBS: 'scoring.jobs',
  APPLICATION_NOTIFICATIONS: 'application.notifications',
  APPLICATION_NOTIFICATIONS_DLQ: 'application.notifications.dlq',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export const ALL_QUEUE_NAMES: readonly QueueName[] = Object.values(QUEUE_NAMES);
