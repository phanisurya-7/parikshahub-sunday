import { z } from 'zod';

/**
 * Parses a YYYY-MM-DD (or valid ISO) date string and verifies that it represents
 * a real calendar date in the past.
 */
function parseValidPastDate(value: string): Date | null {
  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  let parsed: Date;

  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]);
    const day = Number(ymdMatch[3]);
    parsed = new Date(Date.UTC(year, month - 1, day));

    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      return null;
    }
  } else {
    const timestamp = Date.parse(value);
    if (Number.isNaN(timestamp)) {
      return null;
    }
    parsed = new Date(timestamp);
  }

  // Date of birth must be strictly in the past (and not absurdly old)
  const now = new Date();
  if (parsed >= now || parsed.getUTCFullYear() < 1900) {
    return null;
  }

  return parsed;
}

export const fullNameSchema = z
  .string('Full name is required')
  .trim()
  .min(2, 'Full name must be at least 2 characters')
  .max(150, 'Full name must be at most 150 characters');

export const dateOfBirthSchema = z
  .string('Date of birth is required')
  .trim()
  .min(1, 'Date of birth is required')
  .transform((value, ctx) => {
    const parsed = parseValidPastDate(value);
    if (!parsed) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Date of birth must be a valid past date (YYYY-MM-DD)',
      });
      return z.NEVER;
    }
    return parsed;
  });

export const phoneSchema = z
  .string('Phone number is required')
  .trim()
  .regex(/^\+?[0-9\s\-()]{7,20}$/, 'Invalid phone number format')
  .refine((value) => {
    const digitCount = value.replace(/\D/g, '').length;
    return digitCount >= 7 && digitCount <= 15;
  }, 'Phone number must contain between 7 and 15 digits');

export const registerCandidateSchema = z.object({
  fullName: fullNameSchema,
  email: z
    .string('Email is required')
    .trim()
    .min(1, 'Email is required')
    .email('Invalid email address')
    .max(255, 'Email must be at most 255 characters')
    .transform((value) => value.toLowerCase()),
  password: z
    .string('Password is required')
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
  dateOfBirth: dateOfBirthSchema,
  phone: phoneSchema,
});

export type RegisterCandidateInput = z.infer<typeof registerCandidateSchema>;

export const loginCandidateSchema = z.object({
  email: z
    .string('Email is required')
    .trim()
    .min(1, 'Email is required')
    .email('Invalid email address')
    .transform((value) => value.toLowerCase()),
  password: z
    .string('Password is required')
    .min(1, 'Password is required'),
});

export type LoginCandidateInput = z.infer<typeof loginCandidateSchema>;
