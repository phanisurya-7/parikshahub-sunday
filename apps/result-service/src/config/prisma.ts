import { PrismaClient } from '../../generated/prisma';
import { formatError, ServiceStatus } from './env';

// Independent PrismaClient connected strictly to result_db
export const prisma = new PrismaClient();

/**
 * Verifies connectivity to result_db using a lightweight raw query.
 */
export async function checkDatabaseConnection(): Promise<ServiceStatus> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { status: 'up', detail: 'PostgreSQL (result_db) connected' };
  } catch (error) {
    return { status: 'down', detail: formatError(error) };
  }
}
