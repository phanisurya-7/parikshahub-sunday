import { describe, expect, it } from 'vitest';
import { calculateNotificationBackoffMs } from '../services/notification.service';
import {
  listAdminNotificationsQuerySchema,
  retryDeadLetterBodySchema,
} from '../validators/notification.validator';

describe('Notification Service Unit Tests', () => {
  it('computes bounded exponential backoff for retries', () => {
    expect(calculateNotificationBackoffMs(1, 1000, 10_000)).toBe(1000);
    expect(calculateNotificationBackoffMs(2, 1000, 10_000)).toBe(2000);
    expect(calculateNotificationBackoffMs(3, 1000, 10_000)).toBe(4000);
    expect(calculateNotificationBackoffMs(6, 1000, 10_000)).toBe(10_000);
  });

  it('validates admin query filters and DLQ retry overrides', () => {
    expect(
      listAdminNotificationsQuerySchema.safeParse({
        channel: 'EMAIL',
        recipientType: 'DEPARTMENT',
        status: 'SENT',
      }).success
    ).toBe(true);

    expect(
      retryDeadLetterBodySchema.safeParse({
        overrideRecipientAddress: 'recovered@simulated.parikshahub.local',
      }).success
    ).toBe(true);
  });
});
