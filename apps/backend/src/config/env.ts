import path from 'path';
import dotenv from 'dotenv';

// Load variables from the root .env file (when running locally outside Docker).
// Inside Docker Compose, environment variables are injected directly by Docker.
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config();

export interface ServiceStatus {
  status: 'up' | 'down';
  detail?: string;
}

/**
 * Extracts a readable message from standard Errors and Node AggregateErrors.
 */
export function formatError(error: unknown): string {
  if (error instanceof AggregateError && error.errors.length > 0) {
    return error.errors.map(formatError).join('; ');
  }
  if (error instanceof Error) {
    return error.message || error.name;
  }
  return String(error);
}

/**
 * Wraps an async health check with a timeout so /api/health responds promptly
 * even if a backing service is unreachable.
 */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} check timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * Reads JWT_SECRET at runtime without ever providing a hardcoded fallback secret.
 */
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is not configured');
  }
  return secret;
}

/**
 * Reads ADMIN_API_KEY at runtime without ever providing a hardcoded fallback key.
 */
export function getAdminApiKey(): string | null {
  const key = process.env.ADMIN_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

/**
 * Reads PAYMENT_WEBHOOK_SECRET at runtime without ever providing a hardcoded fallback secret.
 */
export function getPaymentWebhookSecret(): string | null {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET?.trim();
  return secret && secret.length > 0 ? secret : null;
}

/**
 * Converts duration strings like "1d", "12h", "30m", "60s", or numeric seconds
 * into milliseconds for HttpOnly cookie maxAge alignment.
 */
export function parseDurationToMs(duration: string): number {
  const trimmed = duration.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1000;
  }
  const match = /^(\d+)([smhd])$/i.exec(trimmed);
  if (!match) {
    return 24 * 60 * 60 * 1000;
  }
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multipliers: Record<string, number> = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return amount * multipliers[unit];
}

export const env = {
  port: Number(process.env.PORT ?? 4000),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '1d',
  databaseUrl:
    process.env.DATABASE_URL ??
    'postgresql://parikshahub:parikshahub_secret@localhost:5432/parikshahub?schema=public',
  redisHost: process.env.REDIS_HOST ?? 'localhost',
  redisPort: Number(process.env.REDIS_PORT ?? 6379),
  minioEndpoint: process.env.MINIO_ENDPOINT ?? 'localhost',
  minioPort: Number(process.env.MINIO_PORT ?? 9000),
  minioUseSsl: process.env.MINIO_USE_SSL === 'true',
  minioAccessKey: process.env.MINIO_ROOT_USER ?? 'minioadmin',
  minioSecretKey: process.env.MINIO_ROOT_PASSWORD ?? 'minioadmin123',
  minioBucket: process.env.MINIO_BUCKET ?? 'parikshahub-uploads',
};
