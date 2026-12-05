import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export interface ServiceStatus {
  status: 'up' | 'down';
  detail?: string;
}

export function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (secret && secret.length >= 16) {
    return secret;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET must be at least 16 characters in production');
  }
  return 'parikshahub-dev-secret-change-me';
}

export function getAdminApiKey(): string | null {
  const key = process.env.ADMIN_API_KEY?.trim();
  if (key && key.length > 0) {
    return key;
  }
  if (process.env.NODE_ENV === 'production') {
    return null;
  }
  return 'parikshahub-dev-admin-key-change-me';
}

export const env = {
  port: Number(process.env.PORT ?? 4003),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
  databaseUrl:
    process.env.DATABASE_URL ??
    'postgresql://parikshahub:parikshahub_secret@localhost:5432/result_db?schema=public',
  redisHost: process.env.REDIS_HOST ?? 'localhost',
  redisPort: Number(process.env.REDIS_PORT ?? 6379),
  minioEndpoint: process.env.MINIO_ENDPOINT ?? 'localhost',
  minioPort: Number(process.env.MINIO_PORT ?? 9000),
  minioUseSsl: process.env.MINIO_USE_SSL === 'true',
  minioAccessKey: process.env.MINIO_ROOT_USER ?? 'minioadmin',
  minioSecretKey: process.env.MINIO_ROOT_PASSWORD ?? 'minioadmin123',
  minioBucket: process.env.MINIO_BUCKET ?? 'parikshahub-uploads',
};
