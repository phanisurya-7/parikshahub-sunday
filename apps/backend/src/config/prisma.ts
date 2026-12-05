import { PrismaClient } from '@prisma/client';
import { formatError, ServiceStatus } from './env';

// Single shared PrismaClient instance (similar to a SQLAlchemy Engine/SessionLocal)
export const prisma = new PrismaClient();

/**
 * Verifies PostgreSQL connectivity using a lightweight raw query.
 */
export async function checkDatabaseConnection(): Promise<ServiceStatus> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { status: 'up', detail: 'PostgreSQL connected' };
  } catch (error) {
    return { status: 'down', detail: formatError(error) };
  }
}
