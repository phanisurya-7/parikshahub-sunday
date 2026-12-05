import path from 'path';
import dotenv from 'dotenv';

// Load root .env when running locally outside Docker Compose
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config();

export interface ServiceStatus {
  status: 'up' | 'down';
  detail?: string;
}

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
 * Reads ADMIN_API_KEY at runtime without a hardcoded fallback key.
 */
export function getAdminApiKey(): string | null {
  const key = process.env.ADMIN_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

/**
 * Reads JWT_SECRET at runtime without any hardcoded fallback secret.
 */
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is not configured');
  }
  return secret;
}

export const env = {
  port: Number(process.env.PORT ?? 4002),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
  databaseUrl:
    process.env.DATABASE_URL ??
    'postgresql://parikshahub:parikshahub_secret@localhost:5432/exam_ops_db?schema=public',
  redisHost: process.env.REDIS_HOST ?? 'localhost',
  redisPort: Number(process.env.REDIS_PORT ?? 6379),
  minioEndpoint: process.env.MINIO_ENDPOINT ?? 'localhost',
  minioPort: Number(process.env.MINIO_PORT ?? 9000),
  minioUseSsl: process.env.MINIO_USE_SSL === 'true',
  minioAccessKey: process.env.MINIO_ROOT_USER ?? 'minioadmin',
  minioSecretKey: process.env.MINIO_ROOT_PASSWORD ?? 'minioadmin123',
  minioBucket: process.env.MINIO_BUCKET ?? 'parikshahub-uploads',
};
