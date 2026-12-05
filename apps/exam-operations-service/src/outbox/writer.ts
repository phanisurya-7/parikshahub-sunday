import { OutboxStatus, Prisma } from '../../generated/prisma';
import { ParikshaHubEvent, validateDomainEvent } from '../config/contracts';

export type OutboxTransactionClient = Pick<Prisma.TransactionClient, 'outboxEvent'>;

/**
 * Validates a domain event against @parikshahub/contracts and writes it to
 * exam_ops_db.outbox_events within the caller's active PostgreSQL transaction.
 */
export async function enqueueOutboxEvent(
  tx: OutboxTransactionClient,
  params: {
    aggregateType: string;
    event: ParikshaHubEvent;
  }
): Promise<void> {
  const validation = validateDomainEvent(params.event);
  if (!validation.valid) {
    throw new Error(
      `Invalid outbox event (${params.event.eventType}): ${validation.errors.join('; ')}`
    );
  }

  await tx.outboxEvent.create({
    data: {
      id: params.event.eventId,
      aggregateType: params.aggregateType,
      aggregateId: params.event.aggregateId,
      eventType: params.event.eventType,
      eventVersion: params.event.eventVersion,
      payload: params.event.payload as unknown as Prisma.InputJsonValue,
      status: OutboxStatus.PENDING,
      createdAt: new Date(params.event.occurredAt),
    },
  });
}
