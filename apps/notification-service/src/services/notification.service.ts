import crypto from 'crypto';
import { JobsOptions, Queue, UnrecoverableError } from 'bullmq';
import {
  DeliveryOutcome,
  NotificationChannel,
  NotificationStatus,
  Prisma,
} from '../../generated/prisma';
import {
  AdmitCardIssuedV1Event,
  EVENT_TYPES,
  normalizeResultPublishedEvent,
  QUEUE_NAMES,
  ResultPublishedEvent,
  validateDomainEvent,
} from '../config/contracts';
import { getDepartmentNotificationEmail } from '../config/env';
import { prisma } from '../config/prisma';
import { redisConnectionOptions } from '../config/redis';
import { defaultSimulatedTransport, DeliveryTransport } from './delivery.simulator';

export const NOTIFICATION_CONSUMER_NAME = 'notification-service.application-notifications';

export class NotificationServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'NotificationServiceError';
  }
}

export interface NotificationQueueAdapter {
  add(name: string, data: unknown, opts?: JobsOptions): Promise<unknown>;
  close(): Promise<void>;
}

export interface DeliverNotificationJobPayload {
  jobType: 'DELIVER_NOTIFICATION';
  notificationId: string;
  correlationId: string;
}

export function calculateNotificationBackoffMs(
  attempt: number,
  baseBackoffMs = 1000,
  maxBackoffMs = 60_000
): number {
  const exponent = Math.max(0, attempt - 1);
  return Math.min(baseBackoffMs * Math.pow(2, exponent), maxBackoffMs);
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

interface OutboundNotificationSpec {
  logicalKey: string;
  eventId: string;
  eventType: string;
  eventVersion: number;
  correlationId: string;
  aggregateId: string;
  aggregateSequence: number | null;
  recipientType: 'CANDIDATE' | 'DEPARTMENT';
  recipientId: string;
  recipientAddress: string;
  fallbackEmail: string | null;
  channel: NotificationChannel;
  template: string;
  subject: string;
  body: string;
  maxAttempts?: number;
  metadata?: Record<string, unknown>;
}

async function createDeduplicatedNotification(
  tx: Prisma.TransactionClient,
  spec: OutboundNotificationSpec
): Promise<{ created: boolean; recordId: string }> {
  const dedupKey = `${spec.logicalKey}__${spec.channel}`;
  const existing = await tx.notificationRecord.findUnique({
    where: { dedupKey },
    select: { id: true },
  });
  if (existing) {
    return { created: false, recordId: existing.id };
  }

  try {
    const row = await tx.notificationRecord.create({
      data: {
        logicalKey: spec.logicalKey,
        dedupKey,
        eventId: spec.eventId,
        eventType: spec.eventType,
        eventVersion: spec.eventVersion,
        correlationId: spec.correlationId,
        aggregateId: spec.aggregateId,
        aggregateSequence: spec.aggregateSequence,
        recipientType: spec.recipientType,
        recipientId: spec.recipientId,
        recipientAddress: spec.recipientAddress,
        channel: spec.channel,
        template: spec.template,
        subject: spec.subject.slice(0, 250),
        body: spec.body.slice(0, 4000),
        payload: {
          ...(spec.metadata ?? {}),
          ...(spec.fallbackEmail ? { fallbackEmail: spec.fallbackEmail } : {}),
        } as Prisma.InputJsonValue,
        status: NotificationStatus.PENDING,
        maxAttempts: spec.maxAttempts ?? 3,
      },
      select: { id: true },
    });
    return { created: true, recordId: row.id };
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const winner = await tx.notificationRecord.findUnique({
        where: { dedupKey },
        select: { id: true },
      });
      if (winner) {
        return { created: false, recordId: winner.id };
      }
    }
    throw err;
  }
}

async function claimProcessedAndSequence(
  tx: Prisma.TransactionClient,
  params: {
    eventId: string;
    eventType: string;
    aggregateId: string;
    aggregateSequence?: number;
  }
): Promise<'proceed' | 'duplicate' | 'stale_sequence'> {
  const claimed = await tx.$queryRaw<Array<{ event_id: string }>>`
    INSERT INTO "processed_events" ("event_id", "consumer_name")
    VALUES (${params.eventId}::uuid, ${NOTIFICATION_CONSUMER_NAME})
    ON CONFLICT ("event_id", "consumer_name") DO NOTHING
    RETURNING "event_id"
  `;

  if (claimed.length === 0) {
    return 'duplicate';
  }

  if (params.aggregateSequence !== undefined) {
    const seqRows = await tx.$queryRaw<Array<{ last_sequence: number }>>`
      INSERT INTO "aggregate_sequence_states" ("event_type", "aggregate_id", "last_sequence", "updated_at")
      VALUES (${params.eventType}, ${params.aggregateId}, ${params.aggregateSequence}, NOW())
      ON CONFLICT ("event_type", "aggregate_id") DO UPDATE
      SET "last_sequence" = EXCLUDED."last_sequence",
          "updated_at" = NOW()
      WHERE EXCLUDED."last_sequence" >= "aggregate_sequence_states"."last_sequence"
      RETURNING "last_sequence"
    `;
    if (seqRows.length === 0) {
      return 'stale_sequence';
    }
  }

  return 'proceed';
}

function buildAdmitCardNotificationSpecs(
  event: AdmitCardIssuedV1Event
): OutboundNotificationSpec[] {
  const { payload, eventId, correlationId, eventVersion, aggregateSequence } = event;
  const candidateName = payload.candidateName ?? 'Candidate';
  const smsAddress = payload.candidatePhone ?? `+919000000001`;
  const emailAddress =
    payload.candidateEmail ?? `candidate.${payload.candidateId}@simulated.parikshahub.local`;
  const actionLabel = payload.isRegeneration ? 'reissued' : 'issued';
  const examLabel = payload.examCode ?? payload.examId;

  return [
    {
      logicalKey: `admit_card_issued__${payload.admitCardId}__${payload.candidateId}`,
      eventId,
      eventType: event.eventType,
      eventVersion,
      correlationId,
      aggregateId: event.aggregateId,
      aggregateSequence: aggregateSequence ?? payload.admitCardVersion ?? null,
      recipientType: 'CANDIDATE',
      recipientId: payload.candidateId,
      recipientAddress: smsAddress,
      fallbackEmail: emailAddress,
      channel: NotificationChannel.SMS,
      template: 'ADMIT_CARD_ISSUED',
      subject: `Admit card ${actionLabel} for ${examLabel}`,
      body: `Dear ${candidateName}, your admit card (v${payload.admitCardVersion ?? 1}, Roll No ${payload.rollNumber}) for ${examLabel} has been ${actionLabel}. Download it from ParikshaHub.`,
      metadata: {
        admitCardId: payload.admitCardId,
        applicationId: payload.applicationId,
        examId: payload.examId,
        rollNumber: payload.rollNumber,
      },
    },
  ];
}

function buildResultPublishedNotificationSpecs(
  event: ResultPublishedEvent
): OutboundNotificationSpec[] {
  const normalized = normalizeResultPublishedEvent(event);
  const { eventId, correlationId, eventVersion, aggregateSequence } = event;
  const examLabel = normalized.examCode ?? normalized.examId;
  const specs: OutboundNotificationSpec[] = [];

  if (normalized.recipients && normalized.recipients.length > 0) {
    for (const r of normalized.recipients) {
      const template = normalized.isCorrection ? 'RESULT_CORRECTED' : 'RESULT_PUBLISHED';
      const prefix = normalized.isCorrection ? 'result_corrected' : 'result_published';
      const email =
        r.email ?? `candidate.${r.candidateId}@simulated.parikshahub.local`;
      const phone = r.phone ?? `+919000000002`;

      specs.push({
        logicalKey: `${prefix}__${normalized.publicationId}__${r.applicationId}`,
        eventId,
        eventType: event.eventType,
        eventVersion,
        correlationId,
        aggregateId: event.aggregateId,
        aggregateSequence: aggregateSequence ?? normalized.publicationVersion,
        recipientType: 'CANDIDATE',
        recipientId: r.candidateId,
        recipientAddress: phone,
        fallbackEmail: email,
        channel: NotificationChannel.SMS,
        template,
        subject: normalized.isCorrection
          ? `Corrected result published for ${examLabel} (v${normalized.publicationVersion})`
          : `Exam results published for ${examLabel}`,
        body: normalized.isCorrection
          ? `Dear ${r.candidateName}, corrected result v${normalized.publicationVersion} for ${examLabel} (Roll ${r.rollNumber}) is published. Normalized Score: ${r.normalizedScore}, Rank: ${r.rank}. Reason: ${normalized.correctionReason ?? 'Authorized correction'}.`
          : `Dear ${r.candidateName}, result v${normalized.publicationVersion} for ${examLabel} (Roll ${r.rollNumber}) is published. Normalized Score: ${r.normalizedScore}, Rank: ${r.rank}.`,
        metadata: {
          publicationId: normalized.publicationId,
          publicationVersion: normalized.publicationVersion,
          examId: normalized.examId,
          applicationId: r.applicationId,
          rank: r.rank,
          normalizedScore: r.normalizedScore,
          isCorrection: normalized.isCorrection,
        },
      });
    }
  } else {
    // Backward-compatible legacy v1 ResultPublished without inline recipients
    const template = normalized.isCorrection ? 'RESULT_CORRECTED' : 'RESULT_PUBLISHED';
    specs.push({
      logicalKey: `result_published_summary__${normalized.publicationId}`,
      eventId,
      eventType: event.eventType,
      eventVersion,
      correlationId,
      aggregateId: event.aggregateId,
      aggregateSequence: aggregateSequence ?? normalized.publicationVersion,
      recipientType: 'CANDIDATE',
      recipientId: `exam:${normalized.examId}`,
      recipientAddress: '+919000000003',
      fallbackEmail: `candidates.${normalized.examId}@simulated.parikshahub.local`,
      channel: NotificationChannel.SMS,
      template,
      subject: `Exam results published for ${examLabel} (v${normalized.publicationVersion})`,
      body: `Results for ${examLabel} (${normalized.totalCandidates} candidates) are now available.`,
      metadata: {
        publicationId: normalized.publicationId,
        publicationVersion: normalized.publicationVersion,
        examId: normalized.examId,
      },
    });
  }

  if (normalized.isCorrection || normalized.departmentNotificationRequired) {
    specs.push({
      logicalKey: `department_result_correction__${normalized.publicationId}`,
      eventId,
      eventType: event.eventType,
      eventVersion,
      correlationId,
      aggregateId: event.aggregateId,
      aggregateSequence: aggregateSequence ?? normalized.publicationVersion,
      recipientType: 'DEPARTMENT',
      recipientId: 'EXAM_CONTROLLER_DEPARTMENT',
      recipientAddress: getDepartmentNotificationEmail(),
      fallbackEmail: null,
      channel: NotificationChannel.EMAIL,
      template: 'DEPARTMENT_RESULT_CORRECTION',
      subject: `[Department Notice] Result Correction Published for ${examLabel} (v${normalized.publicationVersion})`,
      body: `Controlled correction publication v${normalized.publicationVersion} (${normalized.publicationId}) was issued for ${examLabel} by ${normalized.correctedBy ?? 'admin'}. Previous publication: ${normalized.previousPublicationId ?? 'N/A'}. Reason: ${normalized.correctionReason ?? 'Not specified'}. Total affected candidates: ${normalized.totalCandidates}.`,
      metadata: {
        publicationId: normalized.publicationId,
        previousPublicationId: normalized.previousPublicationId,
        publicationVersion: normalized.publicationVersion,
        examId: normalized.examId,
        correctionReason: normalized.correctionReason,
        correctedBy: normalized.correctedBy,
      },
    });
  }

  return specs;
}

/**
 * Executes a single simulated delivery attempt for a notification record.
 * Handles retries, automatic SMS -> Email fallback upon final SMS failure,
 * and dead-lettering + DLQ dispatch when retries exhaust.
 */
export async function attemptNotificationDelivery(
  notificationId: string,
  options: {
    transport?: DeliveryTransport;
    deliveryQueue?: NotificationQueueAdapter;
    dlqQueue?: NotificationQueueAdapter;
    backoffBaseMs?: number;
    logger?: Pick<Console, 'log' | 'warn' | 'error'>;
    enqueueRetriesToQueue?: boolean;
  } = {}
): Promise<{
  notificationId: string;
  status: NotificationStatus;
  fallbackCreatedId?: string;
  deadLettered: boolean;
}> {
  const transport = options.transport ?? defaultSimulatedTransport;
  const logger = options.logger ?? console;
  const backoffBaseMs = options.backoffBaseMs ?? 1000;

  const record = await prisma.notificationRecord.findUnique({
    where: { id: notificationId },
  });
  if (!record) {
    throw new UnrecoverableError(`NotificationRecord ${notificationId} not found`);
  }

  if (record.status === NotificationStatus.SENT) {
    return { notificationId: record.id, status: record.status, deadLettered: false };
  }

  if (record.status === NotificationStatus.FAILED) {
    return { notificationId: record.id, status: record.status, deadLettered: false };
  }

  if (record.status === NotificationStatus.DEAD_LETTER) {
    return { notificationId: record.id, status: record.status, deadLettered: true };
  }

  const nextAttempt = record.attempts + 1;
  const msg = {
    notificationId: record.id,
    channel: record.channel,
    recipientAddress: record.recipientAddress,
    subject: record.subject,
    body: record.body,
    correlationId: record.correlationId,
    attempt: nextAttempt,
  };

  try {
    const result =
      record.channel === NotificationChannel.SMS
        ? await transport.sendSms(msg)
        : await transport.sendEmail(msg);

    await prisma.$transaction(async (tx) => {
      await tx.notificationDeliveryAttempt.create({
        data: {
          notificationId: record.id,
          attemptNumber: nextAttempt,
          channel: record.channel,
          provider: result.provider,
          outcome: DeliveryOutcome.SUCCESS,
        },
      });
      await tx.notificationRecord.update({
        where: { id: record.id },
        data: {
          attempts: nextAttempt,
          status: NotificationStatus.SENT,
          sentAt: new Date(),
          lastError: null,
          nextAttemptAt: null,
        },
      });
    });

    return {
      notificationId: record.id,
      status: NotificationStatus.SENT,
      deadLettered: false,
    };
  } catch (err) {
    const errMsg = (err instanceof Error ? err.message : String(err)).slice(0, 480);
    const delayMs = calculateNotificationBackoffMs(nextAttempt, backoffBaseMs);
    const nextAttemptAt = new Date(Date.now() + delayMs);

    const payloadObj =
      typeof record.payload === 'object' && record.payload !== null
        ? (record.payload as Record<string, unknown>)
        : {};
    const fallbackEmail =
      typeof payloadObj.fallbackEmail === 'string' && payloadObj.fallbackEmail.trim()
        ? payloadObj.fallbackEmail.trim()
        : null;

    // Retries remaining -> record FAILED attempt and let BullMQ retry with backoff
    if (nextAttempt < record.maxAttempts) {
      await prisma.$transaction(async (tx) => {
        await tx.notificationDeliveryAttempt.create({
          data: {
            notificationId: record.id,
            attemptNumber: nextAttempt,
            channel: record.channel,
            provider:
              record.channel === NotificationChannel.SMS
                ? 'SIMULATED_SMS_GATEWAY'
                : 'SIMULATED_EMAIL_SMTP',
            outcome: DeliveryOutcome.FAILED,
            errorMessage: errMsg,
          },
        });
        await tx.notificationRecord.update({
          where: { id: record.id },
          data: {
            attempts: nextAttempt,
            lastError: errMsg,
            nextAttemptAt,
          },
        });
      });

      if (options.enqueueRetriesToQueue && options.deliveryQueue) {
        await options.deliveryQueue.add(
          'DELIVER_NOTIFICATION',
          {
            jobType: 'DELIVER_NOTIFICATION',
            notificationId: record.id,
            correlationId: record.correlationId,
          } satisfies DeliverNotificationJobPayload,
          {
            jobId: `notif__${record.id}__a${nextAttempt + 1}`,
            delay: delayMs,
            removeOnComplete: 500,
            removeOnFail: 1000,
          }
        );
      }

      logger.warn(
        `[notification-worker] Attempt ${nextAttempt}/${record.maxAttempts} failed for id=${record.id} channel=${record.channel}: ${errMsg}`
      );

      return {
        notificationId: record.id,
        status: NotificationStatus.PENDING,
        deadLettered: false,
      };
    }

    // Final attempt exhausted -> trigger automatic SMS->EMAIL fallback if SMS + email exists
    if (record.channel === NotificationChannel.SMS && fallbackEmail) {
      const fallbackInfo = await prisma.$transaction(async (tx) => {
        await tx.notificationDeliveryAttempt.create({
          data: {
            notificationId: record.id,
            attemptNumber: nextAttempt,
            channel: NotificationChannel.SMS,
            provider: 'SIMULATED_SMS_GATEWAY',
            outcome: DeliveryOutcome.FAILED,
            errorMessage: errMsg,
          },
        });

        await tx.notificationRecord.update({
          where: { id: record.id },
          data: {
            attempts: nextAttempt,
            status: NotificationStatus.FAILED,
            lastError: errMsg,
            fallbackTriggered: true,
            nextAttemptAt: null,
          },
        });

        const emailDedupKey = `${record.logicalKey}__${NotificationChannel.EMAIL}`;
        const existingEmail = await tx.notificationRecord.findUnique({
          where: { dedupKey: emailDedupKey },
          select: { id: true },
        });
        if (existingEmail) {
          return { created: false, emailId: existingEmail.id };
        }

        try {
          const emailRow = await tx.notificationRecord.create({
            data: {
              logicalKey: record.logicalKey,
              dedupKey: emailDedupKey,
              eventId: record.eventId,
              eventType: record.eventType,
              eventVersion: record.eventVersion,
              correlationId: record.correlationId,
              aggregateId: record.aggregateId,
              aggregateSequence: record.aggregateSequence,
              recipientType: record.recipientType,
              recipientId: record.recipientId,
              recipientAddress: fallbackEmail,
              channel: NotificationChannel.EMAIL,
              template: record.template,
              subject: record.subject,
              body: record.body,
              payload: {
                ...payloadObj,
                fallbackFromNotificationId: record.id,
              } as Prisma.InputJsonValue,
              status: NotificationStatus.PENDING,
              maxAttempts: record.maxAttempts,
              fallbackFromChannel: NotificationChannel.SMS,
            },
            select: { id: true },
          });
          return { created: true, emailId: emailRow.id };
        } catch (uniqueErr) {
          if (isUniqueConstraintError(uniqueErr)) {
            const winner = await tx.notificationRecord.findUnique({
              where: { dedupKey: emailDedupKey },
              select: { id: true },
            });
            if (winner) {
              return { created: false, emailId: winner.id };
            }
          }
          throw uniqueErr;
        }
      });

      logger.warn(
        `[notification-worker] SMS failed permanently for id=${record.id}; triggering EMAIL fallback id=${fallbackInfo.emailId} to=${fallbackEmail}`
      );

      // Immediately attempt fallback Email delivery (if it succeeds, Email becomes SENT cleanly;
      // if it fails, Email itself follows retry + DLQ lifecycle!)
      await attemptNotificationDelivery(fallbackInfo.emailId, options);

      return {
        notificationId: record.id,
        status: NotificationStatus.FAILED,
        fallbackCreatedId: fallbackInfo.emailId,
        deadLettered: false,
      };
    }

    // No fallback available (or already Email) -> transition to DEAD_LETTER & publish to DLQ
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.notificationDeliveryAttempt.create({
        data: {
          notificationId: record.id,
          attemptNumber: nextAttempt,
          channel: record.channel,
          provider:
            record.channel === NotificationChannel.SMS
              ? 'SIMULATED_SMS_GATEWAY'
              : 'SIMULATED_EMAIL_SMTP',
          outcome: DeliveryOutcome.FAILED,
          errorMessage: errMsg,
        },
      });

      await tx.notificationRecord.update({
        where: { id: record.id },
        data: {
          attempts: nextAttempt,
          status: NotificationStatus.DEAD_LETTER,
          lastError: errMsg,
          deadLetteredAt: now,
          nextAttemptAt: null,
        },
      });

      await tx.notificationDeadLetter.upsert({
        where: { notificationId: record.id },
        create: {
          notificationId: record.id,
          reason: errMsg,
          attempts: nextAttempt,
          payload: {
            logicalKey: record.logicalKey,
            eventId: record.eventId,
            eventType: record.eventType,
            channel: record.channel,
            recipientId: record.recipientId,
            recipientAddress: record.recipientAddress,
            correlationId: record.correlationId,
          } as Prisma.InputJsonValue,
        },
        update: {
          reason: errMsg,
          attempts: nextAttempt,
          resolvedAt: null,
          resolvedBy: null,
        },
      });
    });

    if (options.dlqQueue) {
      await options.dlqQueue.add(
        'NOTIFICATION_DEAD_LETTER',
        {
          notificationId: record.id,
          eventId: record.eventId,
          eventType: record.eventType,
          channel: record.channel,
          recipientAddress: record.recipientAddress,
          reason: errMsg,
          attempts: nextAttempt,
        },
        {
          jobId: `dlq__${record.id}__${nextAttempt}`,
          removeOnComplete: false,
        }
      );
    }

    logger.error(
      `[notification-worker] Dead-lettered notification id=${record.id} channel=${record.channel} attempts=${nextAttempt} reason="${errMsg}"`
    );

    return {
      notificationId: record.id,
      status: NotificationStatus.DEAD_LETTER,
      deadLettered: true,
    };
  }
}

/**
 * Processes an incoming event or direct delivery job on `application.notifications`.
 */
export async function processNotificationQueueJob(
  rawData: unknown,
  options: {
    transport?: DeliveryTransport;
    deliveryQueue?: NotificationQueueAdapter;
    dlqQueue?: NotificationQueueAdapter;
    logger?: Pick<Console, 'log' | 'warn' | 'error'>;
    deliverSynchronously?: boolean;
  } = {}
): Promise<{
  status: 'processed' | 'duplicate' | 'stale_sequence' | 'ignored' | 'delivered';
  notificationIds: string[];
}> {
  const logger = options.logger ?? console;

  if (
    typeof rawData === 'object' &&
    rawData !== null &&
    (rawData as Record<string, unknown>).jobType === 'DELIVER_NOTIFICATION'
  ) {
    const jobData = rawData as DeliverNotificationJobPayload;
    if (!jobData.notificationId) {
      throw new UnrecoverableError('Invalid DELIVER_NOTIFICATION job missing notificationId');
    }
    const res = await attemptNotificationDelivery(jobData.notificationId, {
      ...options,
      enqueueRetriesToQueue: true,
    });
    return {
      status: res.status === NotificationStatus.SENT ? 'delivered' : 'processed',
      notificationIds: [jobData.notificationId],
    };
  }

  const validation = validateDomainEvent(rawData);
  if (!validation.valid) {
    if (options.dlqQueue) {
      await options.dlqQueue
        .add('MALFORMED_EVENT', { rawData, errors: validation.errors }, { removeOnComplete: false })
        .catch(() => {});
    }
    throw new UnrecoverableError(
      `Invalid event envelope on ${QUEUE_NAMES.APPLICATION_NOTIFICATIONS}: ${validation.errors.join('; ')}`
    );
  }

  const event = validation.value;
  let specs: OutboundNotificationSpec[] = [];

  if (event.eventType === EVENT_TYPES.ADMIT_CARD_ISSUED) {
    specs = buildAdmitCardNotificationSpecs(event);
  } else if (event.eventType === EVENT_TYPES.RESULT_PUBLISHED) {
    specs = buildResultPublishedNotificationSpecs(event);
  } else {
    logger.warn(
      `[notification-consumer] Ignoring unsupported eventType=${event.eventType} eventId=${event.eventId} correlationId=${event.correlationId}`
    );
    return { status: 'ignored', notificationIds: [] };
  }

  const txResult = await prisma.$transaction(async (tx) => {
    const claimState = await claimProcessedAndSequence(tx, {
      eventId: event.eventId,
      eventType: event.eventType,
      aggregateId: event.aggregateId,
      aggregateSequence: event.aggregateSequence,
    });

    if (claimState !== 'proceed') {
      return { claimState, createdIds: [] as string[] };
    }

    const createdIds: string[] = [];
    for (const spec of specs) {
      const outcome = await createDeduplicatedNotification(tx, spec);
      if (outcome.created) {
        createdIds.push(outcome.recordId);
      }
    }
    return { claimState: 'proceed' as const, createdIds };
  });

  if (txResult.claimState === 'duplicate') {
    logger.log(
      `[notification-consumer] Duplicate event ignored eventType=${event.eventType} eventId=${event.eventId} correlationId=${event.correlationId}`
    );
    return { status: 'duplicate', notificationIds: [] };
  }

  if (txResult.claimState === 'stale_sequence') {
    logger.warn(
      `[notification-consumer] Stale out-of-order event ignored eventType=${event.eventType} aggregateId=${event.aggregateId} seq=${String(event.aggregateSequence)} eventId=${event.eventId}`
    );
    return { status: 'stale_sequence', notificationIds: [] };
  }

  logger.log(
    `[notification-consumer] Scheduled ${txResult.createdIds.length} notification(s) eventType=${event.eventType} v${event.eventVersion} eventId=${event.eventId} correlationId=${event.correlationId}`
  );

  for (const id of txResult.createdIds) {
    if (options.deliverSynchronously === false && options.deliveryQueue) {
      await options.deliveryQueue.add(
        'DELIVER_NOTIFICATION',
        {
          jobType: 'DELIVER_NOTIFICATION',
          notificationId: id,
          correlationId: event.correlationId,
        } satisfies DeliverNotificationJobPayload,
        { jobId: `notif__${id}__a1`, removeOnComplete: 500, removeOnFail: 1000 }
      );
    } else {
      await attemptNotificationDelivery(id, {
        ...options,
        enqueueRetriesToQueue: options.deliverSynchronously !== true && Boolean(options.deliveryQueue),
      });
    }
  }

  return { status: 'processed', notificationIds: txResult.createdIds };
}

/**
 * Safely retries a dead-lettered notification without re-sending already SENT channels.
 */
export async function retryDeadLetterNotification(
  deadLetterId: string,
  adminActorId: string,
  options: { transport?: DeliveryTransport; overrideRecipientAddress?: string } = {}
) {
  const dlqRow = await prisma.notificationDeadLetter.findUnique({
    where: { id: deadLetterId },
    include: { notification: true },
  });
  if (!dlqRow) {
    throw new NotificationServiceError('Dead-letter notification not found', 404);
  }
  if (dlqRow.notification.status === NotificationStatus.SENT) {
    throw new NotificationServiceError('Notification has already been SENT', 409);
  }

  await prisma.$transaction(async (tx) => {
    await tx.notificationRecord.update({
      where: { id: dlqRow.notificationId },
      data: {
        status: NotificationStatus.PENDING,
        attempts: 0,
        lastError: null,
        deadLetteredAt: null,
        ...(options.overrideRecipientAddress
          ? { recipientAddress: options.overrideRecipientAddress.trim() }
          : {}),
      },
    });
    await tx.notificationDeadLetter.update({
      where: { id: dlqRow.id },
      data: {
        resolvedAt: new Date(),
        resolvedBy: adminActorId,
      },
    });
  });

  const deliveryResult = await attemptNotificationDelivery(dlqRow.notificationId, {
    transport: options.transport,
  });

  const updated = await prisma.notificationRecord.findUnique({
    where: { id: dlqRow.notificationId },
    include: { deliveryAttempts: { orderBy: [{ attemptNumber: 'asc' }] } },
  });

  return { deliveryResult, notification: updated };
}

export async function listCandidateNotifications(candidateId: string) {
  return prisma.notificationRecord.findMany({
    where: { recipientId: candidateId, recipientType: 'CANDIDATE' },
    include: { deliveryAttempts: { orderBy: [{ attemptNumber: 'asc' }] } },
    orderBy: [{ createdAt: 'desc' }],
    take: 100,
  });
}

export async function listAdminNotifications(filters: {
  eventType?: string;
  channel?: NotificationChannel;
  status?: NotificationStatus;
  recipientType?: string;
}) {
  return prisma.notificationRecord.findMany({
    where: {
      ...(filters.eventType ? { eventType: filters.eventType } : {}),
      ...(filters.channel ? { channel: filters.channel } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.recipientType ? { recipientType: filters.recipientType } : {}),
    },
    include: { deliveryAttempts: { orderBy: [{ attemptNumber: 'asc' }] } },
    orderBy: [{ createdAt: 'desc' }],
    take: 200,
  });
}

export async function listDeadLetterNotifications(onlyUnresolved?: boolean) {
  return prisma.notificationDeadLetter.findMany({
    where: onlyUnresolved ? { resolvedAt: null } : {},
    include: { notification: true },
    orderBy: [{ createdAt: 'desc' }],
    take: 200,
  });
}

export function createBullMqQueueAdapter(queueName: string): Queue {
  return new Queue(queueName, { connection: redisConnectionOptions });
}
