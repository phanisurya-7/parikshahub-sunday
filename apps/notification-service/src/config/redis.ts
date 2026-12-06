import IORedis from 'ioredis';
import { env, formatError, ServiceStatus } from './env';

export const redisConnectionOptions = {
  host: env.redisHost,
  port: env.redisPort,
  maxRetriesPerRequest: null as null,
  enableReadyCheck: true,
};

export const redis = new IORedis({
  ...redisConnectionOptions,
  lazyConnect: true,
});

redis.on('error', (err) => {
  console.error('[notification-service:redis] Connection error:', err.message);
});

export async function checkRedisConnection(): Promise<ServiceStatus> {
  try {
    if (redis.status === 'wait') {
      await redis.connect();
    }
    const pong = await redis.ping();
    return { status: pong === 'PONG' ? 'up' : 'down', detail: `Redis PING -> ${pong}` };
  } catch (error) {
    return { status: 'down', detail: formatError(error) };
  }
}
