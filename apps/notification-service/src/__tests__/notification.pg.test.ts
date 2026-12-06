import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { Queue } from 'bullmq';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { NotificationChannel, NotificationStatus } from '../../generated/prisma';
import { app } from '../app';
import { createEventEnvelope, EVENT_TYPES, QUEUE_NAMES } from '../config/contracts';
import { prisma } from '../config/prisma';
import { redis, redisConnectionOptions } from '../config/redis';
import { DeliveryTransport } from '../services/delivery.simulator';
import {
  attemptNotificationDelivery,
  processNotificationQueueJob,
  retryDeadLetterNotification,
} from '../services/notification.service';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

describe.runIf(RUN_PG)('Phase J Notification Reliability, Fallback & DLQ PG Tests', () => {
  const ts = Date.now();
  const createdEventIds: string[] = [];
  const createdAggIds: string[] = [];
  const dlqQueueName = `${QUEUE_NAMES.APPLICATION_NOTIFICATIONS_DLQ}.pgtest.${ts}`;
  const adminKey = `pg-notif-admin-${ts}`;

  afterAll(async () => {
    vi.unstubAllEnvs();
    const dlqQ = new Queue(dlqQueueName, { connection: redisConnectionOptions });
    await dlqQ.obliterate({ force: true }).catch(() => {});
    await dlqQ.close().catch(() => {});

    if (createdEventIds.length > 0) {
      await prisma.notificationRecord.deleteMany({
        where: { eventId: { in: createdEventIds } },
      });
      await prisma.processedEvent.deleteMany({
        where: { eventId: { in: createdEventIds } },
      });
    }
    if (createdAggIds.length > 0) {
      await prisma.aggregateSequenceState.deleteMany({
        where: { aggregateId: { in: createdAggIds } },
      });
    }
    await redis.quit().catch(() => {});
    await prisma.$disconnect();
  });

  it('Scenarios 8 & 12: handles ResultPublished v1 and v2 compatibly and prevents duplicate notifications under concurrent duplicate delivery', async () => {
    const examV1Id = crypto.randomUUID();
    const pubV1Id = crypto.randomUUID();
    const v1EventId = crypto.randomUUID();
    createdEventIds.push(v1EventId);
    createdAggIds.push(examV1Id);

    const legacyV1Event = createEventEnvelope({
      eventId: v1EventId,
      eventType: EVENT_TYPES.RESULT_PUBLISHED,
      eventVersion: 1,
      aggregateId: examV1Id,
      payload: {
        publicationId: pubV1Id,
        examId: examV1Id,
        answerKeyVersionId: crypto.randomUUID(),
        meritListVersion: 1,
        totalCandidates: 1,
        normalised: false,
        publishedAt: new Date().toISOString(),
      },
    });

    const examV2Id = crypto.randomUUID();
    const pubV2Id = crypto.randomUUID();
    const v2EventId = crypto.randomUUID();
    const appId = crypto.randomUUID();
    const candId = crypto.randomUUID();
    createdEventIds.push(v2EventId);
    createdAggIds.push(examV2Id);

    const v2Event = createEventEnvelope({
      eventId: v2EventId,
      eventType: EVENT_TYPES.RESULT_PUBLISHED,
      eventVersion: 2,
      aggregateId: examV2Id,
      aggregateSequence: 1,
      payload: {
        publicationId: pubV2Id,
        examId: examV2Id,
        examCode: `NOTIF-${ts}`,
        answerKeyVersionId: crypto.randomUUID(),
        meritListVersion: 1,
        publicationVersion: 1,
        totalCandidates: 1,
        normalised: false,
        scoringAlgorithmVersion: 'v1',
        normalizationVersion: 'v1',
        releaseAt: new Date().toISOString(),
        publishedAt: new Date().toISOString(),
        isCorrection: false,
        previousPublicationId: null,
        correctionReason: null,
        correctedBy: null,
        departmentNotificationRequired: false,
        recipients: [
          {
            applicationId: appId,
            applicationNumber: `APP-N-${ts}`,
            candidateId: candId,
            candidateName: 'Priya Singh',
            email: 'priya@simulated.parikshahub.local',
            phone: '+919900001111',
            rollNumber: `NR-${ts}-1`,
            rank: 1,
            rawScore: 40,
            normalizedScore: 40,
          },
        ],
      },
    });

    // Legacy v1 event validates and delivers cleanly
    const v1Outcome = await processNotificationQueueJob(legacyV1Event);
    expect(v1Outcome.status).toBe('processed');

    // Concurrent duplicate delivery of v2 event creates strictly ONE notification row!
    const v2Outcomes = await Promise.all([
      processNotificationQueueJob(v2Event),
      processNotificationQueueJob(v2Event),
      processNotificationQueueJob(v2Event),
    ]);
    expect(v2Outcomes.filter((o) => o.status === 'processed').length).toBe(1);
    expect(v2Outcomes.filter((o) => o.status === 'duplicate').length).toBe(2);

    const v2Records = await prisma.notificationRecord.findMany({
      where: { eventId: v2EventId },
    });
    expect(v2Records.length).toBe(1);
    expect(v2Records[0].status).toBe(NotificationStatus.SENT);
    expect(v2Records[0].channel).toBe(NotificationChannel.SMS);
  });

  it('Scenario 9: triggers Email fallback cleanly upon persistent SMS failure without duplicate SMS or duplicate Email sends', async () => {
    const eventId = crypto.randomUUID();
    const examId = crypto.randomUUID();
    const admitCardId = crypto.randomUUID();
    const candId = crypto.randomUUID();
    createdEventIds.push(eventId);
    createdAggIds.push(admitCardId);

    const admitEvent = createEventEnvelope({
      eventId,
      eventType: EVENT_TYPES.ADMIT_CARD_ISSUED,
      aggregateId: admitCardId,
      aggregateSequence: 1,
      payload: {
        admitCardId,
        examId,
        applicationId: crypto.randomUUID(),
        candidateId: candId,
        centreId: crypto.randomUUID(),
        rollNumber: `ROLL-FB-${ts}`,
        s3Bucket: 'parikshahub-uploads',
        s3Key: `admit-cards/fb/${admitCardId}.pdf`,
        checksumSha256: 'c'.repeat(64),
        issuedAt: new Date().toISOString(),
        admitCardVersion: 1,
        candidateName: 'Fallback Candidate',
        candidatePhone: '+9199FAIL_SMS', // triggers simulated SMS error
        candidateEmail: 'fallback.ok@simulated.parikshahub.local',
      },
    });

    const smsSentCount = { count: 0 };
    const emailSentCount = { count: 0 };
    const trackingTransport: DeliveryTransport = {
      async sendSms() {
        smsSentCount.count += 1;
        throw new Error('Simulated SMS carrier 503');
      },
      async sendEmail(msg) {
        emailSentCount.count += 1;
        return { provider: 'SIMULATED_EMAIL_SMTP', providerMessageId: `ok_${msg.notificationId}` };
      },
    };

    // Initial consume creates SMS record (maxAttempts=3) & runs Attempt 1
    const first = await processNotificationQueueJob(admitEvent, {
      transport: trackingTransport,
    });
    expect(first.status).toBe('processed');
    const smsRecordId = first.notificationIds[0];

    // Simulate BullMQ retries: attempt 2 fails -> attempt 3 fails -> auto fallback to EMAIL succeeds!
    await attemptNotificationDelivery(smsRecordId, { transport: trackingTransport });
    const finalTry = await attemptNotificationDelivery(smsRecordId, { transport: trackingTransport });
    expect(finalTry.status).toBe(NotificationStatus.FAILED);
    expect(finalTry.fallbackCreatedId).toBeTruthy();

    // Replay delivery attempt on same SMS record must NOT recreate email or resend SMS
    await attemptNotificationDelivery(smsRecordId, { transport: trackingTransport });

    const allForAdmit = await prisma.notificationRecord.findMany({
      where: { eventId },
      orderBy: [{ createdAt: 'asc' }],
    });
    expect(allForAdmit.length).toBe(2);
    expect(allForAdmit[0].channel).toBe(NotificationChannel.SMS);
    expect(allForAdmit[0].status).toBe(NotificationStatus.FAILED);
    expect(allForAdmit[0].fallbackTriggered).toBe(true);

    expect(allForAdmit[1].channel).toBe(NotificationChannel.EMAIL);
    expect(allForAdmit[1].fallbackFromChannel).toBe(NotificationChannel.SMS);
    expect(allForAdmit[1].status).toBe(NotificationStatus.SENT);
    expect(smsSentCount.count).toBe(3);
    expect(emailSentCount.count).toBe(1);
  });

  it('Scenario 10, 11 & 14: dead-letters repeatedly failing department notification, enables safe admin retry, guards out-of-order sequences, and notifies department on corrections', async () => {
    vi.stubEnv('ADMIN_API_KEY', adminKey);
    vi.stubEnv('DEPARTMENT_NOTIFICATION_EMAIL', 'fail-email@deadletter.local');

    const examId = crypto.randomUUID();
    const pub2Id = crypto.randomUUID();
    const pub1LateId = crypto.randomUUID();
    const corrEventId = crypto.randomUUID();
    const staleEventId = crypto.randomUUID();
    createdEventIds.push(corrEventId, staleEventId);
    createdAggIds.push(examId);

    const corrV2Event = createEventEnvelope({
      eventId: corrEventId,
      eventType: EVENT_TYPES.RESULT_PUBLISHED,
      eventVersion: 2,
      aggregateId: examId,
      aggregateSequence: 2,
      payload: {
        publicationId: pub2Id,
        examId,
        examCode: `CORR-${ts}`,
        answerKeyVersionId: crypto.randomUUID(),
        meritListVersion: 2,
        publicationVersion: 2,
        totalCandidates: 1,
        normalised: true,
        scoringAlgorithmVersion: 'v1',
        normalizationVersion: 'v1',
        releaseAt: new Date().toISOString(),
        publishedAt: new Date().toISOString(),
        isCorrection: true,
        previousPublicationId: pub1LateId,
        correctionReason: 'Revised final marks per scrutiny committee',
        correctedBy: 'controller-admin',
        departmentNotificationRequired: true,
        recipients: [
          {
            applicationId: crypto.randomUUID(),
            applicationNumber: `APP-C-${ts}`,
            candidateId: crypto.randomUUID(),
            candidateName: 'Neha Patel',
            email: 'neha@simulated.parikshahub.local',
            phone: '+919911223344',
            rollNumber: `CR-${ts}-1`,
            rank: 1,
            rawScore: 18,
            normalizedScore: 90,
          },
        ],
      },
    });

    // Scenario 14: Correction creates BOTH candidate RESULT_CORRECTED and department DEPARTMENT_RESULT_CORRECTION
    await processNotificationQueueJob(corrV2Event);

    const deptRecord = await prisma.notificationRecord.findFirst({
      where: { eventId: corrEventId, recipientType: 'DEPARTMENT' },
    });
    expect(deptRecord).toBeTruthy();
    expect(deptRecord!.template).toBe('DEPARTMENT_RESULT_CORRECTION');

    // Scenario 10: Repeated Email failures put department notification into DEAD_LETTER + DLQ queue
    const dlqQueue = new Queue(dlqQueueName, { connection: redisConnectionOptions });
    await attemptNotificationDelivery(deptRecord!.id, { dlqQueue });
    const dlResult = await attemptNotificationDelivery(deptRecord!.id, { dlqQueue });
    expect(dlResult.deadLettered).toBe(true);
    expect(dlResult.status).toBe(NotificationStatus.DEAD_LETTER);

    const dlRow = await prisma.notificationDeadLetter.findUnique({
      where: { notificationId: deptRecord!.id },
    });
    expect(dlRow).toBeTruthy();

    // Admin inspects & safely retries dead-letter notification via API with fixed address
    let server!: http.Server;
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const retryRes = await fetch(
        `${baseUrl}/api/notifications/admin/dead-letters/${dlRow!.id}/retry`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-admin-api-key': adminKey },
          body: JSON.stringify({
            overrideRecipientAddress: 'exam-department@parikshahub.local',
          }),
        }
      );
      expect(retryRes.status).toBe(200);
      const retryBody = (await retryRes.json()) as {
        notification: { status: string; attempts: number };
      };
      expect(retryBody.notification.status).toBe(NotificationStatus.SENT);

      // Re-retrying an already SENT notification returns 409 safely without duplicate send
      const secondRetry = await retryDeadLetterNotification(dlRow!.id, 'admin-2').catch((e) => e);
      expect(secondRetry.statusCode).toBe(409);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Scenario 11: Stale out-of-order aggregateSequence=1 arriving after sequence=2 is safely ignored
    const staleV2Event = createEventEnvelope({
      eventId: staleEventId,
      eventType: EVENT_TYPES.RESULT_PUBLISHED,
      eventVersion: 2,
      aggregateId: examId,
      aggregateSequence: 1, // older than already processed sequence 2!
      payload: {
        publicationId: pub1LateId,
        examId,
        examCode: `CORR-${ts}`,
        answerKeyVersionId: crypto.randomUUID(),
        meritListVersion: 1,
        publicationVersion: 1,
        totalCandidates: 1,
        normalised: true,
        scoringAlgorithmVersion: 'v1',
        normalizationVersion: 'v1',
        releaseAt: new Date().toISOString(),
        publishedAt: new Date().toISOString(),
        isCorrection: false,
        previousPublicationId: null,
        correctionReason: null,
        correctedBy: null,
        departmentNotificationRequired: false,
      },
    });

    const staleOutcome = await processNotificationQueueJob(staleV2Event);
    expect(staleOutcome.status).toBe('stale_sequence');
    expect(
      await prisma.notificationRecord.count({ where: { eventId: staleEventId } })
    ).toBe(0);
  });
});
