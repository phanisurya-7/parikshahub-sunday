import Redis from 'ioredis';
import type { ConnectionOptions } from 'bullmq';
import { env, formatError, ServiceStatus, withTimeout } from './env';

// Shared Redis connection config for both ioredis and BullMQ queues/workers.
// BullMQ requires `maxRetriesPerRequest: null` so blocking queue commands never time out.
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

// Prevent unhandled error events from crashing the Node process if Redis is offline.
redis.on('error', () => {
  // Errors are surfaced via checkRedisConnection()
});

/**
 * Verifies Redis connectivity by sending a PING command.
 */
export async function checkRedisConnection(): Promise<ServiceStatus> {
  try {
    const pong = await withTimeout(
      (async () => {
        if (redis.status === 'wait') {
          await redis.connect();
        }
        return redis.ping();
      })(),
      2000,
      'Redis'
    );
    return { status: pong === 'PONG' ? 'up' : 'down', detail: `Redis responded: ${pong}` };
  } catch (error) {
    return { status: 'down', detail: formatError(error) };
  }
}
