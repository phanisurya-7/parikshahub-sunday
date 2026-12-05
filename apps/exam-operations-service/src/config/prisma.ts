import { PrismaClient } from '../../generated/prisma';
import { formatError, ServiceStatus } from './env';

// Independent PrismaClient connected strictly to exam_ops_db
export const prisma = new PrismaClient();

/**
 * Verifies connectivity to exam_ops_db using a lightweight raw query.
 */
export async function checkDatabaseConnection(): Promise<ServiceStatus> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { status: 'up', detail: 'PostgreSQL (exam_ops_db) connected' };
  } catch (error) {
    return { status: 'down', detail: formatError(error) };
  }
}
