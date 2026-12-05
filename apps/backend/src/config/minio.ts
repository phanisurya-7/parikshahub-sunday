import * as Minio from 'minio';
import { env, formatError, ServiceStatus, withTimeout } from './env';

// S3-compatible object storage client targeting local Silo (pgsty/silo, MinIO-compatible)
export const minioClient = new Minio.Client({
  endPoint: env.minioEndpoint,
  port: env.minioPort,
  useSSL: env.minioUseSsl,
  accessKey: env.minioAccessKey,
  secretKey: env.minioSecretKey,
});

export const MINIO_BUCKET = env.minioBucket;

/**
 * Creates the default bucket on startup if it does not already exist.
 */
export async function ensureBucketExists(): Promise<void> {
  const exists = await minioClient.bucketExists(MINIO_BUCKET);
  if (!exists) {
    await minioClient.makeBucket(MINIO_BUCKET);
  }
}

/**
 * Verifies MinIO connectivity by checking whether the configured bucket exists.
 */
export async function checkMinioConnection(): Promise<ServiceStatus> {
  try {
    const exists = await withTimeout(minioClient.bucketExists(MINIO_BUCKET), 2000, 'MinIO');
    return {
      status: 'up',
      detail: exists
        ? `Bucket "${MINIO_BUCKET}" ready`
        : `Connected (bucket "${MINIO_BUCKET}" not created yet)`,
    };
  } catch (error) {
    return { status: 'down', detail: formatError(error) };
  }
}
