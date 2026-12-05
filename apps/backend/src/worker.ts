import { env } from './config/env';
import { prisma } from './config/prisma';
import { OutboxRelay } from './outbox/relay';

async function startWorker() {
  const relay = new OutboxRelay({
    pollIntervalMs: Number(process.env.OUTBOX_POLL_INTERVAL_MS ?? 1000),
    batchSize: Number(process.env.OUTBOX_BATCH_SIZE ?? 50),
  });

  console.log(
    `[outbox-relay] Starting ParikshaHub outbox relay (env=${env.nodeEnv}, redis=${env.redisHost}:${env.redisPort})`
  );

  relay.start();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[outbox-relay] Received ${signal}, shutting down cleanly...`);
    await relay.stop();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void startWorker().catch(async (err) => {
  console.error('[outbox-relay] Fatal startup error:', err);
  await prisma.$disconnect();
  process.exit(1);
});
