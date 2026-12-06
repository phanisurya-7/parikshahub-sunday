import { env } from './config/env';
import { checkDatabaseConnection, prisma } from './config/prisma';
import { checkRedisConnection, redis } from './config/redis';
import { createNotificationWorker } from './workers/notification.worker';

async function startWorker() {
  const [dbStatus, redisStatus] = await Promise.all([
    checkDatabaseConnection(),
    checkRedisConnection(),
  ]);

  if (dbStatus.status !== 'up' || redisStatus.status !== 'up') {
    throw new Error(
      `Startup dependency check failed (postgres=${dbStatus.status}, redis=${redisStatus.status})`
    );
  }

  const concurrency = Number(process.env.NOTIFICATION_CONCURRENCY ?? 5);
  const worker = createNotificationWorker({ concurrency });

  await worker.waitUntilReady();

  console.log(
    `[notification-worker] Ready and listening on "application.notifications" (env=${env.nodeEnv}, concurrency=${concurrency}, redis=${env.redisHost}:${env.redisPort})`
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[notification-worker] Received ${signal}, shutting down cleanly...`);
    await worker.close();
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void startWorker().catch(async (err) => {
  console.error('[notification-worker] Fatal startup error:', err);
  await redis.quit().catch(() => {});
  await prisma.$disconnect();
  process.exit(1);
});
