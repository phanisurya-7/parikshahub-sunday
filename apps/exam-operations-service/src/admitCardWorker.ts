import { env } from './config/env';
import { checkMinioConnection, ensureBucketExists } from './config/minio';
import { checkDatabaseConnection, prisma } from './config/prisma';
import { checkRedisConnection, redis } from './config/redis';
import { createAdmitCardWorker } from './workers/admitCard.worker';

async function startAdmitCardWorker() {
  const [dbStatus, redisStatus] = await Promise.all([
    checkDatabaseConnection(),
    checkRedisConnection(),
  ]);

  if (dbStatus.status !== 'up' || redisStatus.status !== 'up') {
    throw new Error(
      `Startup dependency check failed (postgres=${dbStatus.status}, redis=${redisStatus.status})`
    );
  }

  await ensureBucketExists();
  const minioStatus = await checkMinioConnection();
  if (minioStatus.status !== 'up') {
    throw new Error(`Silo object storage unavailable: ${minioStatus.detail ?? 'down'}`);
  }

  const concurrency = Number(process.env.ADMIT_CARD_CONCURRENCY ?? 4);
  const worker = createAdmitCardWorker({ concurrency });

  await worker.waitUntilReady();

  console.log(
    `[admit-card-worker] Ready and listening on queue "admit-card.jobs" (env=${env.nodeEnv}, concurrency=${concurrency}, redis=${env.redisHost}:${env.redisPort}, silo=${env.minioEndpoint}:${env.minioPort}/${env.minioBucket})`
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[admit-card-worker] Received ${signal}, shutting down cleanly...`);
    await worker.close();
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void startAdmitCardWorker().catch(async (err) => {
  console.error('[admit-card-worker] Fatal startup error:', err);
  await redis.quit().catch(() => {});
  await prisma.$disconnect();
  process.exit(1);
});
