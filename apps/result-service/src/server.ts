import { app } from './app';
import { env } from './config/env';
import { ensureBucketExists } from './config/minio';
import { prisma } from './config/prisma';
import { redis } from './config/redis';

async function startServer() {
  try {
    await ensureBucketExists();
  } catch (err) {
    console.warn(
      '[result-service] Silo bucket check skipped during startup:',
      err instanceof Error ? err.message : String(err)
    );
  }

  const server = app.listen(env.port, () => {
    console.log(
      `[result-service] Listening on http://localhost:${env.port} (${env.nodeEnv})`
    );
  });

  const shutdown = async (signal: string) => {
    console.log(`[result-service] Received ${signal}, shutting down cleanly...`);
    server.close(async () => {
      await redis.quit().catch(() => {});
      await prisma.$disconnect();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void startServer();
