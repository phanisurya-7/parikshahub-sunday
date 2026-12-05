import * as Minio from 'minio';
import { env, formatError, ServiceStatus } from './env';

export const minioClient = new Minio.Client({
  endPoint: env.minioEndpoint,
  port: env.minioPort,
  useSSL: env.minioUseSsl,
  accessKey: env.minioAccessKey,
  secretKey: env.minioSecretKey,
});

export const MINIO_BUCKET = env.minioBucket;

export interface ObjectStorageAdapter {
  ensureBucketExists(): Promise<void>;
  uploadPdf(objectKey: string, buffer: Buffer, metadata?: Record<string, string>): Promise<void>;
  getPdfBuffer(objectKey: string): Promise<Buffer>;
}

/**
 * Ensures the configured Silo bucket exists before worker/API operations.
 */
export async function ensureBucketExists(): Promise<void> {
  const exists = await minioClient.bucketExists(MINIO_BUCKET);
  if (!exists) {
    await minioClient.makeBucket(MINIO_BUCKET);
  }
}

/**
 * Verifies Silo/MinIO connectivity and bucket readiness.
 */
export async function checkMinioConnection(): Promise<ServiceStatus> {
  try {
    const exists = await minioClient.bucketExists(MINIO_BUCKET);
    return {
      status: 'up',
      detail: exists
        ? `Bucket "${MINIO_BUCKET}" ready`
        : `Connected (bucket "${MINIO_BUCKET}" missing)`,
    };
  } catch (error) {
    return { status: 'down', detail: formatError(error) };
  }
}

export async function uploadAdmitCardPdf(
  objectKey: string,
  buffer: Buffer,
  metadata: Record<string, string> = {}
): Promise<void> {
  await ensureBucketExists();
  await minioClient.putObject(MINIO_BUCKET, objectKey, buffer, buffer.length, {
    'Content-Type': 'application/pdf',
    ...metadata,
  });
}

export async function downloadAdmitCardPdf(objectKey: string): Promise<Buffer> {
  const stream = await minioClient.getObject(MINIO_BUCKET, objectKey);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export const defaultObjectStorage: ObjectStorageAdapter = {
  ensureBucketExists,
  uploadPdf: uploadAdmitCardPdf,
  getPdfBuffer: downloadAdmitCardPdf,
};
