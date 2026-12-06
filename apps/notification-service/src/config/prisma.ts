import { PrismaClient } from '../../generated/prisma';
import { formatError, ServiceStatus } from './env';

export const prisma = new PrismaClient();

export async function checkDatabaseConnection(): Promise<ServiceStatus> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { status: 'up', detail: 'PostgreSQL (notification_db) connected' };
  } catch (error) {
    return { status: 'down', detail: formatError(error) };
  }
}
