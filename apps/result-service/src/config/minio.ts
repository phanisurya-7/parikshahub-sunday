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

export interface ResultObjectStorageAdapter {
  ensureBucketExists(): Promise<void>;
  getObjectBuffer(bucket: string, objectKey: string): Promise<Buffer>;
  putObjectBuffer(
    bucket: string,
    objectKey: string,
    buffer: Buffer,
    contentType: string,
    metadata?: Record<string, string>
  ): Promise<void>;
}

export async function ensureBucketExists(): Promise<void> {
  const exists = await minioClient.bucketExists(MINIO_BUCKET);
  if (!exists) {
    await minioClient.makeBucket(MINIO_BUCKET);
  }
}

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

export async function getObjectBuffer(bucket: string, objectKey: string): Promise<Buffer> {
  const stream = await minioClient.getObject(bucket, objectKey);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function putObjectBuffer(
  bucket: string,
  objectKey: string,
  buffer: Buffer,
  contentType: string,
  metadata: Record<string, string> = {}
): Promise<void> {
  await ensureBucketExists();
  await minioClient.putObject(bucket, objectKey, buffer, buffer.length, {
    'Content-Type': contentType,
    ...metadata,
  });
}

export const defaultResultStorage: ResultObjectStorageAdapter = {
  ensureBucketExists,
  getObjectBuffer,
  putObjectBuffer,
};
