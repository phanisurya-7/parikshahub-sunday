import { z } from 'zod';

export const createCentreSchema = z.strictObject({
  centreCode: z
    .string('centreCode is required')
    .trim()
    .min(2, 'centreCode must be at least 2 characters')
    .max(50, 'centreCode must be at most 50 characters')
    .regex(
      /^[A-Za-z0-9_-]+$/,
      'centreCode may only contain letters, numbers, hyphens, and underscores'
    )
    .transform((value) => value.toUpperCase()),
  name: z
    .string('name is required')
    .trim()
    .min(2, 'name must be at least 2 characters')
    .max(200, 'name must be at most 200 characters'),
  address: z
    .string('address is required')
    .trim()
    .min(5, 'address must be at least 5 characters')
    .max(1000, 'address must be at most 1000 characters'),
  district: z
    .string('district is required')
    .trim()
    .min(2, 'district must be at least 2 characters')
    .max(120, 'district must be at most 120 characters'),
  totalCapacity: z
    .number('totalCapacity must be an integer')
    .int('totalCapacity must be a whole integer')
    .min(1, 'totalCapacity must be a positive integer')
    .max(100_000, 'totalCapacity exceeds maximum allowed capacity'),
  isActive: z.boolean('isActive must be a boolean').optional(),
});

export type CreateCentreInput = z.infer<typeof createCentreSchema>;

export const listCentresQuerySchema = z.strictObject({
  district: z
    .string()
    .trim()
    .min(1, 'district filter cannot be empty')
    .max(120, 'district filter must be at most 120 characters')
    .optional(),
  isActive: z
    .enum(['true', 'false'], 'isActive must be "true" or "false"')
    .transform((val) => val === 'true')
    .optional(),
});

export type ListCentresFilter = z.infer<typeof listCentresQuerySchema>;
