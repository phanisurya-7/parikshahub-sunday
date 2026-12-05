import { env } from './config/env';
import { checkDatabaseConnection, prisma } from './config/prisma';
import { checkRedisConnection, redis } from './config/redis';
import { createExamOpsEventsWorker } from './workers/examOpsEvents.worker';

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

  const concurrency = Number(process.env.CONSUMER_CONCURRENCY ?? 5);
  const worker = createExamOpsEventsWorker({ concurrency });

  await worker.waitUntilReady();

  console.log(
    `[exam-ops-worker] Ready and listening on queue "exam-ops.events" (env=${env.nodeEnv}, concurrency=${concurrency}, redis=${env.redisHost}:${env.redisPort})`
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[exam-ops-worker] Received ${signal}, shutting down cleanly...`);
    await worker.close();
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void startWorker().catch(async (err) => {
  console.error('[exam-ops-worker] Fatal startup error:', err);
  await redis.quit().catch(() => {});
  await prisma.$disconnect();
  process.exit(1);
});
