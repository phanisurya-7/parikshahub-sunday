import { z } from 'zod';
import { dateOfBirthSchema, fullNameSchema, phoneSchema } from './auth.validator';

// Strict schema: only fullName, phone, and dateOfBirth are permitted.
// Any restricted or unknown field (id, email, passwordHash, candidateId, etc.) is rejected.
export const updateCandidateProfileSchema = z
  .strictObject({
    fullName: fullNameSchema.optional(),
    phone: phoneSchema.optional(),
    dateOfBirth: dateOfBirthSchema.optional(),
  })
  .refine(
    (data) =>
      data.fullName !== undefined || data.phone !== undefined || data.dateOfBirth !== undefined,
    {
      message: 'At least one valid field (fullName, phone, or dateOfBirth) must be provided',
    }
  );

export type UpdateCandidateProfileInput = z.infer<typeof updateCandidateProfileSchema>;
