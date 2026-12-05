import Redis from 'ioredis';
import type { ConnectionOptions } from 'bullmq';
import { env, formatError, ServiceStatus } from './env';

// Shared Redis connection config for BullMQ workers (maxRetriesPerRequest: null required by BullMQ)
export const redisConnectionOptions: ConnectionOptions = {
  host: env.redisHost,
  port: env.redisPort,
  maxRetriesPerRequest: null,
};

export const redis = new Redis({
  host: env.redisHost,
  port: env.redisPort,
  maxRetriesPerRequest: null,
  lazyConnect: true,
  enableOfflineQueue: false,
  connectTimeout: 2000,
  retryStrategy: (times) => Math.min(times * 500, 5000),
});

redis.on('error', () => {
  // Handled via readiness/ping checks
});

export async function checkRedisConnection(): Promise<ServiceStatus> {
  try {
    if (redis.status === 'wait') {
      await redis.connect();
    }
    const pong = await redis.ping();
    return { status: pong === 'PONG' ? 'up' : 'down', detail: `Redis responded: ${pong}` };
  } catch (error) {
    return { status: 'down', detail: formatError(error) };
  }
}
