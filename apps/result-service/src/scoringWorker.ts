import { env } from './config/env';
import { checkMinioConnection, ensureBucketExists } from './config/minio';
import { checkDatabaseConnection, prisma } from './config/prisma';
import { checkRedisConnection, redis } from './config/redis';
import { createScoringWorker } from './workers/scoring.worker';

async function startScoringWorker() {
  const [dbStatus, redisStatus, minioStatus] = await Promise.all([
    checkDatabaseConnection(),
    checkRedisConnection(),
    checkMinioConnection(),
  ]);

  if (dbStatus.status !== 'up' || redisStatus.status !== 'up' || minioStatus.status !== 'up') {
    throw new Error(
      `Startup dependency check failed (postgres=${dbStatus.status}, redis=${redisStatus.status}, minio=${minioStatus.status})`
    );
  }

  await ensureBucketExists();

  const concurrency = Number(process.env.SCORING_CONCURRENCY ?? 4);
  const worker = createScoringWorker({ concurrency });

  await worker.waitUntilReady();

  console.log(
    `[result-scoring-worker] Ready and listening on queue "scoring.jobs" (env=${env.nodeEnv}, concurrency=${concurrency})`
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[result-scoring-worker] Received ${signal}, shutting down cleanly...`);
    await worker.close();
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void startScoringWorker().catch(async (err) => {
  console.error('[result-scoring-worker] Fatal startup error:', err);
  await redis.quit().catch(() => {});
  await prisma.$disconnect();
  process.exit(1);
});
