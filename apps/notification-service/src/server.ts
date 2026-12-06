import { app } from './app';
import { env } from './config/env';
import { prisma } from './config/prisma';
import { redis } from './config/redis';

async function startServer() {
  const server = app.listen(env.port, () => {
    console.log(
      `[notification-service] Listening on http://localhost:${env.port} (${env.nodeEnv})`
    );
  });

  const shutdown = async (signal: string) => {
    console.log(`[notification-service] Received ${signal}, shutting down cleanly...`);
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
