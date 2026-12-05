import { app } from './app';
import { env, formatError } from './config/env';
import { ensureBucketExists } from './config/minio';

async function startServer() {
  // Ensure the default MinIO bucket exists (non-fatal if MinIO is not running yet)
  try {
    await ensureBucketExists();
    console.log(`[minio] Bucket "${env.minioBucket}" is ready.`);
  } catch (error) {
    console.warn(`[minio] Bucket initialization skipped (${formatError(error)}).`);
  }

  app.listen(env.port, () => {
    console.log(`[backend] ParikshaHub API listening on http://localhost:${env.port}`);
    console.log(`[backend] Health endpoint: http://localhost:${env.port}/api/health`);
  });
}

startServer();
