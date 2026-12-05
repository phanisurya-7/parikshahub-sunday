import { app } from './app';
import { env, formatError } from './config/env';
import { ensureBucketExists } from './config/minio';

async function startServer() {
  try {
    await ensureBucketExists();
    console.log(`[minio] Bucket "${env.minioBucket}" is ready.`);
  } catch (error) {
    console.warn(`[minio] Bucket initialization skipped (${formatError(error)}).`);
  }

  app.listen(env.port, () => {
    console.log(
      `[exam-operations-service] Listening internally on http://localhost:${env.port}`
    );
    console.log(
      `[exam-operations-service] Health endpoint: http://localhost:${env.port}/api/health`
    );
  });
}

void startServer();
