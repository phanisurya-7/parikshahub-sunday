import { z } from 'zod';
import { NotificationChannel, NotificationStatus } from '../../generated/prisma';

export const uuidParamSchema = z.object({
  id: z.string().uuid('id must be a valid UUID'),
});

export const listAdminNotificationsQuerySchema = z.object({
  eventType: z.string().trim().min(1).max(80).optional(),
  channel: z.nativeEnum(NotificationChannel).optional(),
  status: z.nativeEnum(NotificationStatus).optional(),
  recipientType: z.enum(['CANDIDATE', 'DEPARTMENT']).optional(),
});

export const listDeadLettersQuerySchema = z.object({
  onlyUnresolved: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export const retryDeadLetterBodySchema = z.object({
  overrideRecipientAddress: z.string().trim().min(3).max(255).optional(),
});
