import { env } from './config/env';
import { checkDatabaseConnection, prisma } from './config/prisma';
import { checkRedisConnection, redis } from './config/redis';
import { OutboxRelay } from './outbox/relay';
import { createResultEventsWorker } from './workers/resultEvents.worker';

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
  const worker = createResultEventsWorker({ concurrency });
  const outboxRelay = new OutboxRelay({
    pollIntervalMs: Number(process.env.OUTBOX_POLL_INTERVAL_MS ?? 500),
  });

  await worker.waitUntilReady();
  outboxRelay.start();

  console.log(
    `[result-events-worker] Ready: listening on "result.events" + outbox relay (env=${env.nodeEnv}, concurrency=${concurrency})`
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[result-events-worker] Received ${signal}, shutting down cleanly...`);
    await outboxRelay.stop();
    await worker.close();
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void startWorker().catch(async (err) => {
  console.error('[result-events-worker] Fatal startup error:', err);
  await redis.quit().catch(() => {});
  await prisma.$disconnect();
  process.exit(1);
});
