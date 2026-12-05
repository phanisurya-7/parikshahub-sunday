import bcrypt from 'bcryptjs';
import jwt, { SignOptions } from 'jsonwebtoken';
import { CookieOptions } from 'express';
import { Prisma } from '@prisma/client';
import { env, getJwtSecret, parseDurationToMs } from '../config/env';
import { prisma } from '../config/prisma';
import { LoginCandidateInput, RegisterCandidateInput } from '../validators/auth.validator';

const BCRYPT_SALT_ROUNDS = 12;
export const AUTH_COOKIE_NAME = 'parikshahub_token';

export const SAFE_CANDIDATE_SELECT = {
  id: true,
  fullName: true,
  email: true,
  dateOfBirth: true,
  phone: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Thrown when attempting to register a candidate with an email that already exists.
 */
export class DuplicateEmailError extends Error {
  public readonly statusCode = 409;

  constructor(message = 'A candidate with this email already exists') {
    super(message);
    this.name = 'DuplicateEmailError';
  }
}

/**
 * Thrown when login fails due to unknown email or incorrect password.
 * Uses the same generic message in both cases to prevent account enumeration.
 */
export class InvalidCredentialsError extends Error {
  public readonly statusCode = 401;

  constructor(message = 'Invalid email or password') {
    super(message);
    this.name = 'InvalidCredentialsError';
  }
}

export interface SafeCandidate {
  id: string;
  fullName: string;
  email: string;
  dateOfBirth: Date;
  phone: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Base cookie attributes shared by login (set) and logout (clear).
 */
function getBaseAuthCookieOptions(): CookieOptions {
  const isProduction = env.nodeEnv === 'production';
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'strict' : 'lax',
    path: '/',
  };
}

/**
 * Cookie settings tailored for local HTTP dev vs HTTPS production.
 */
export function getAuthCookieOptions(): CookieOptions {
  return {
    ...getBaseAuthCookieOptions(),
    maxAge: parseDurationToMs(env.jwtExpiresIn),
  };
}

/**
 * Matching cookie options required by Express res.clearCookie().
 */
export function getClearAuthCookieOptions(): CookieOptions {
  return getBaseAuthCookieOptions();
}

function toSafeCandidate(candidate: SafeCandidate & { passwordHash?: string }): SafeCandidate {
  return {
    id: candidate.id,
    fullName: candidate.fullName,
    email: candidate.email,
    dateOfBirth: candidate.dateOfBirth,
    phone: candidate.phone,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
  };
}

/**
 * Registers a new candidate:
 * 1. Normalizes email (trim + lowercase)
 * 2. Checks for duplicate email
 * 3. Hashes password with bcryptjs (never stores plaintext)
 * 4. Persists candidate and returns safe fields without passwordHash
 */
export async function registerCandidate(input: RegisterCandidateInput): Promise<SafeCandidate> {
  const normalizedEmail = input.email.trim().toLowerCase();

  const existingCandidate = await prisma.candidate.findUnique({
    where: { email: normalizedEmail },
    select: { id: true },
  });

  if (existingCandidate) {
    throw new DuplicateEmailError();
  }

  const passwordHash = await bcrypt.hash(input.password, BCRYPT_SALT_ROUNDS);

  try {
    return await prisma.candidate.create({
      data: {
        fullName: input.fullName.trim(),
        email: normalizedEmail,
        passwordHash,
        dateOfBirth: input.dateOfBirth,
        phone: input.phone.trim(),
      },
      select: SAFE_CANDIDATE_SELECT,
    });
  } catch (error) {
    // Handle concurrent registrations racing past the pre-check
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new DuplicateEmailError();
    }
    throw error;
  }
}

/**
 * Authenticates a candidate using email and password, returning a signed JWT
 * and the safe candidate profile (without passwordHash).
 */
export async function loginCandidate(
  input: LoginCandidateInput
): Promise<{ token: string; candidate: SafeCandidate }> {
  const normalizedEmail = input.email.trim().toLowerCase();

  const candidate = await prisma.candidate.findUnique({
    where: { email: normalizedEmail },
  });

  if (!candidate) {
    throw new InvalidCredentialsError();
  }

  const passwordMatches = await bcrypt.compare(input.password, candidate.passwordHash);
  if (!passwordMatches) {
    throw new InvalidCredentialsError();
  }

  const signOptions: SignOptions = {
    expiresIn: env.jwtExpiresIn as SignOptions['expiresIn'],
  };

  const token = jwt.sign(
    { sub: candidate.id, email: candidate.email },
    getJwtSecret(),
    signOptions
  );

  return {
    token,
    candidate: toSafeCandidate(candidate),
  };
}

/**
 * Loads the authenticated candidate's safe profile by ID.
 */
export async function getCandidateProfileById(candidateId: string): Promise<SafeCandidate | null> {
  return prisma.candidate.findUnique({
    where: { id: candidateId },
    select: SAFE_CANDIDATE_SELECT,
  });
}
