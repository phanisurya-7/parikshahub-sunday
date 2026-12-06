import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { Queue } from 'bullmq';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdmitCardStatus, AllocationStatus } from '../../generated/prisma';
import { computeSha256Hex } from '../admitCards/pdf';
import {
  AdmitCardJobPayload,
  BULK_ADMIT_CARD_PRIORITY,
  enqueueBulkAdmitCardGeneration,
  enqueuePriorityRegeneration,
  processAdmitCardJob,
  REGENERATE_ADMIT_CARD_PRIORITY,
} from '../admitCards/service';
import { app } from '../app';
import { downloadAdmitCardPdf, ensureBucketExists, minioClient, MINIO_BUCKET } from '../config/minio';
import { prisma } from '../config/prisma';
import { redis, redisConnectionOptions } from '../config/redis';
import { createAdmitCardWorker } from '../workers/admitCard.worker';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

describe.runIf(RUN_PG)('Admit Card PostgreSQL, BullMQ & Silo Integration + Crash Recovery Tests', () => {
  const ts = Date.now();
  const examId = crypto.randomUUID();
  const cand1 = crypto.randomUUID();
  const cand2 = crypto.randomUUID();
  const cand3 = crypto.randomUUID();
  const candCancelled = crypto.randomUUID();

  const app1 = crypto.randomUUID();
  const app2 = crypto.randomUUID();
  const app3 = crypto.randomUUID();
  const appCancelled = crypto.randomUUID();

  const baseQueueName = `admit-card.jobs.pgtest.${ts}`;
  let queueName = `${baseQueueName}.init`;
  let testSeq = 0;
  const testAdminKey = `pg-admit-admin-${ts}`;
  const testJwtSecret = `pg-admit-jwt-secret-key-${ts}`;

  let server: http.Server;
  let baseUrl: string;
  let originalAdminKey: string | undefined;
  let originalJwtSecret: string | undefined;
  let centreId: string;
  let alloc1Id: string;
  const uploadedObjectKeys: string[] = [];

  beforeAll(async () => {
    originalAdminKey = process.env.ADMIN_API_KEY;
    originalJwtSecret = process.env.JWT_SECRET;
    process.env.ADMIN_API_KEY = testAdminKey;
    process.env.JWT_SECRET = testJwtSecret;

    await ensureBucketExists();

    await prisma.examRef.create({
      data: {
        sourceExamId: examId,
        examCode: `AC-EX-${ts}`,
        title: 'National Engineering Screening Test 2026',
        status: 'OPEN',
      },
    });

    const centre = await prisma.examCentre.create({
      data: {
        centreCode: `AC-CEN-${ts}`,
        name: 'National Technical Institute',
        address: '42 University Avenue',
        district: 'Bengaluru Urban',
        totalCapacity: 50,
        isActive: true,
      },
    });
    centreId = centre.id;

    for (const [idx, pair] of [
      [app1, cand1],
      [app2, cand2],
      [app3, cand3],
      [appCancelled, candCancelled],
    ].entries()) {
      await prisma.confirmedApplicationRef.create({
        data: {
          applicationId: pair[0],
          applicationNumber: `APP-AC-${ts}-${idx + 1}`,
          candidateId: pair[1],
          candidateFullName: `Candidate ${idx + 1}`,
          examId,
          sourceEventId: crypto.randomUUID(),
          confirmedAt: new Date(),
        },
      });
    }

    const a1 = await prisma.centreAllocation.create({
      data: {
        examId,
        applicationId: app1,
        candidateId: cand1,
        centreId,
        seatNumber: 'S-0001',
        rollNumber: `ROLL-AC-${ts}-1`,
        allocationStatus: AllocationStatus.ALLOCATED,
      },
    });
    alloc1Id = a1.id;

    await prisma.centreAllocation.createMany({
      data: [
        {
          examId,
          applicationId: app2,
          candidateId: cand2,
          centreId,
          seatNumber: 'S-0002',
          rollNumber: `ROLL-AC-${ts}-2`,
          allocationStatus: AllocationStatus.ALLOCATED,
        },
        {
          examId,
          applicationId: app3,
          candidateId: cand3,
          centreId,
          seatNumber: 'S-0003',
          rollNumber: `ROLL-AC-${ts}-3`,
          allocationStatus: AllocationStatus.ALLOCATED,
        },
        {
          examId,
          applicationId: appCancelled,
          candidateId: candCancelled,
          centreId,
          seatNumber: 'S-0004',
          rollNumber: `ROLL-AC-${ts}-4`,
          allocationStatus: AllocationStatus.CANCELLED,
        },
      ],
    });

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  beforeEach(async () => {
    testSeq += 1;
    queueName = `${baseQueueName}.${testSeq}`;
    const cardIds = (
      await prisma.admitCard.findMany({ where: { examId }, select: { id: true } })
    ).map((c) => c.id);
    if (cardIds.length > 0) {
      await prisma.outboxEvent.deleteMany({
        where: { aggregateId: { in: cardIds } },
      });
    }
    await prisma.admitCardJob.deleteMany({ where: { examId } });
    await prisma.admitCard.deleteMany({ where: { examId } });
  });

  afterAll(async () => {
    for (let i = 1; i <= testSeq; i += 1) {
      const q = new Queue(`${baseQueueName}.${i}`, { connection: redisConnectionOptions });
      try {
        await q.obliterate({ force: true }).catch(() => {});
      } finally {
        await q.close();
      }
    }

    for (const key of uploadedObjectKeys) {
      await minioClient.removeObject(MINIO_BUCKET, key).catch(() => {});
    }

    const cardIds = (
      await prisma.admitCard.findMany({ where: { examId }, select: { id: true } })
    ).map((c) => c.id);
    if (cardIds.length > 0) {
      await prisma.outboxEvent.deleteMany({
        where: { aggregateId: { in: cardIds } },
      });
    }
    await prisma.admitCardJob.deleteMany({ where: { examId } });
    await prisma.admitCard.deleteMany({ where: { examId } });
    await prisma.centreAllocation.deleteMany({ where: { examId } });
    await prisma.confirmedApplicationRef.deleteMany({ where: { examId } });
    if (centreId) {
      await prisma.examCentre.deleteMany({ where: { id: centreId } });
    }
    await prisma.examRef.deleteMany({ where: { sourceExamId: examId } });

    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );

    if (originalAdminKey === undefined) delete process.env.ADMIN_API_KEY;
    else process.env.ADMIN_API_KEY = originalAdminKey;
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;

    await redis.quit().catch(() => {});
    await prisma.$disconnect();
  });

  function cookieFor(candidateId: string) {
    return `parikshahub_token=${jwt.sign({ sub: candidateId }, testJwtSecret)}`;
  }

  it('generates bulk admit cards into Silo, verifies SHA-256, serves concurrent candidate downloads, and blocks unauthorized access', async () => {
    const queue = new Queue<AdmitCardJobPayload>(queueName, { connection: redisConnectionOptions });
    const adapter = {
      add: (name: string, data: AdmitCardJobPayload, opts: any) => queue.add(name, data, opts),
      close: () => queue.close(),
    };

    const bulk = await enqueueBulkAdmitCardGeneration(examId, { queue: adapter });
    expect(bulk.summary).toEqual({
      eligible: 3,
      queued: 3,
      alreadyIssued: 0,
      skippedIneligible: 1,
    });

    const worker = createAdmitCardWorker({
      queueName,
      concurrency: 2,
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await worker.waitUntilReady();

    try {
      await vi.waitFor(
        async () => {
          const issuedCount = await prisma.admitCard.count({
            where: { examId, status: AdmitCardStatus.ISSUED },
          });
          expect(issuedCount).toBe(3);
        },
        { timeout: 15_000, interval: 150 }
      );
    } finally {
      await worker.close();
      await queue.close();
    }

    const card1 = await prisma.admitCard.findFirstOrThrow({
      where: { applicationId: app1, status: AdmitCardStatus.ISSUED },
    });
    uploadedObjectKeys.push(card1.objectKey);
    for (const c of await prisma.admitCard.findMany({ where: { examId } })) {
      if (!uploadedObjectKeys.includes(c.objectKey)) uploadedObjectKeys.push(c.objectKey);
    }

    // Verify Silo PDF bytes match persisted SHA-256 checksum
    const siloBuffer = await downloadAdmitCardPdf(card1.objectKey);
    expect(siloBuffer.subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');
    expect(computeSha256Hex(siloBuffer)).toBe(card1.checksumSha256);

    // Unauthorized and wrong-candidate rejections + missing/cancelled 404
    const unauth = await fetch(`${baseUrl}/api/ops/admit-cards/${app1}/download`);
    expect(unauth.status).toBe(401);

    const wrongCandidate = await fetch(`${baseUrl}/api/ops/admit-cards/${app1}/download`, {
      headers: { cookie: cookieFor(cand2) },
    });
    expect(wrongCandidate.status).toBe(403);

    const cancelledDownload = await fetch(`${baseUrl}/api/ops/admit-cards/${appCancelled}/download`, {
      headers: { cookie: cookieFor(candCancelled) },
    });
    expect(cancelledDownload.status).toBe(404);

    // Concurrent candidate downloads succeed identically without changing stored file
    const downloads = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${baseUrl}/api/ops/admit-cards/${app1}/download`, {
          headers: { cookie: cookieFor(cand1) },
        }).then(async (res) => ({
          status: res.status,
          contentType: res.headers.get('content-type'),
          bytes: Buffer.from(await res.arrayBuffer()),
        }))
      )
    );

    for (const dl of downloads) {
      expect(dl.status).toBe(200);
      expect(dl.contentType).toBe('application/pdf');
      expect(computeSha256Hex(dl.bytes)).toBe(card1.checksumSha256);
    }

    // Duplicate bulk enqueue skips alreadyIssued cards
    const queue2 = new Queue<AdmitCardJobPayload>(queueName, { connection: redisConnectionOptions });
    const bulkRepeat = await enqueueBulkAdmitCardGeneration(examId, {
      queue: {
        add: (name, data, opts) => queue2.add(name, data, opts),
        close: () => queue2.close(),
      },
    });
    await queue2.close();
    expect(bulkRepeat.summary.alreadyIssued).toBe(3);
    expect(bulkRepeat.summary.queued).toBe(0);
  }, 25_000);

  it('processes priority regeneration ahead of bulk backlog, preserves prior versions, and enforces single active ISSUED constraint', async () => {
    const queue = new Queue<AdmitCardJobPayload>(queueName, { connection: redisConnectionOptions });
    const adapter = {
      add: (name: string, data: AdmitCardJobPayload, opts: any) => queue.add(name, data, opts),
      close: () => queue.close(),
    };

    // Seed v1 ISSUED card for app1 (alloc1Id) so regeneration will create v2
    const v1Key = `admit-cards/${examId}/${app1}/v1.pdf`;
    uploadedObjectKeys.push(v1Key);
    const v1Card = await prisma.admitCard.create({
      data: {
        allocationId: alloc1Id,
        applicationId: app1,
        candidateId: cand1,
        examId,
        version: 1,
        status: AdmitCardStatus.ISSUED,
        objectKey: v1Key,
        checksumSha256: '1'.repeat(64),
        issuedAt: new Date(),
      },
    });

    // Partial unique index forbids inserting a second ISSUED card for the same allocation
    await expect(
      prisma.admitCard.create({
        data: {
          allocationId: alloc1Id,
          applicationId: app1,
          candidateId: cand1,
          examId,
          version: 99,
          status: AdmitCardStatus.ISSUED,
          objectKey: `admit-cards/${examId}/${app1}/v99.pdf`,
          checksumSha256: '9'.repeat(64),
          issuedAt: new Date(),
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });

    // Enqueue bulk backlog (app2, app3 at priority 10) BEFORE worker starts, then priority regen (app1 v2 at priority 1)
    await enqueueBulkAdmitCardGeneration(examId, { queue: adapter });
    const regenJob = await enqueuePriorityRegeneration(
      { examId, applicationId: app1, reason: 'Candidate name spelling fix' },
      { queue: adapter }
    );
    expect(regenJob.priority).toBe(REGENERATE_ADMIT_CARD_PRIORITY);
    expect(REGENERATE_ADMIT_CARD_PRIORITY).toBeLessThan(BULK_ADMIT_CARD_PRIORITY);
    expect(regenJob.targetVersion).toBe(2);

    const executionOrder: string[] = [];
    const worker = createAdmitCardWorker({
      queueName,
      concurrency: 1,
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      processor: async (payload, deps) => {
        executionOrder.push(`${payload.applicationId}:v${payload.targetVersion}:p${payload.isRegeneration ? 1 : 10}`);
        return processAdmitCardJob(payload, deps);
      },
    });
    await worker.waitUntilReady();

    try {
      await vi.waitFor(
        async () => {
          const cards = await prisma.admitCard.findMany({ where: { examId } });
          expect(cards.filter((c) => c.status === AdmitCardStatus.ISSUED)).toHaveLength(3);
        },
        { timeout: 15_000, interval: 150 }
      );
    } finally {
      await worker.close();
      await queue.close();
    }

    for (const c of await prisma.admitCard.findMany({ where: { examId } })) {
      if (!uploadedObjectKeys.includes(c.objectKey)) uploadedObjectKeys.push(c.objectKey);
    }

    // Priority regeneration executed FIRST ahead of bulk jobs
    expect(executionOrder[0]).toBe(`${app1}:v2:p1`);

    // Previous v1 preserved as REVOKED while v2 is active ISSUED
    const v1After = await prisma.admitCard.findUnique({ where: { id: v1Card.id } });
    const v2After = await prisma.admitCard.findUnique({
      where: { allocationId_version: { allocationId: alloc1Id, version: 2 } },
    });
    expect(v1After?.status).toBe(AdmitCardStatus.REVOKED);
    expect(v2After?.status).toBe(AdmitCardStatus.ISSUED);
  }, 25_000);

  it('recovers stalled job after abrupt worker crash and retries Silo transient errors without duplicate active cards', async () => {
    const queue = new Queue<AdmitCardJobPayload>(queueName, { connection: redisConnectionOptions });
    const adapter = {
      add: (name: string, data: AdmitCardJobPayload, opts: any) => queue.add(name, data, opts),
      close: () => queue.close(),
    };

    // Enqueue only app1 by cancelling others momentarily or using enqueuePriorityRegeneration for app1 v1
    const jobRecord = await enqueuePriorityRegeneration(
      { examId, applicationId: app1, reason: 'Crash recovery test' },
      { queue: adapter }
    );

    // Step 1: Worker 1 receives job and abruptly crashes (force-close while promise hangs)
    let jobPickedUpByWorker1!: () => void;
    const worker1Started = new Promise<void>((res) => {
      jobPickedUpByWorker1 = res;
    });

    const worker1 = createAdmitCardWorker({
      queueName,
      concurrency: 1,
      lockDuration: 1500,
      stalledInterval: 800,
      maxStalledCount: 3,
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      processor: async () => {
        jobPickedUpByWorker1();
        // Hang indefinitely until worker1 is force-terminated
        return new Promise(() => {});
      },
    });
    await worker1.waitUntilReady();
    await worker1Started;

    // Simulate sudden worker crash leaving the job locked in active state until lockDuration expires
    await worker1.close(true);

    // Step 2: Worker 2 starts; injects 1 transient Silo failure on first recovery attempt, then succeeds on retry!
    let failStorageOnce = true;
    const stalledWarnings: string[] = [];
    const worker2 = createAdmitCardWorker({
      queueName,
      concurrency: 1,
      lockDuration: 2000,
      stalledInterval: 800,
      maxStalledCount: 3,
      logger: {
        log: vi.fn(),
        warn: (msg: string) => stalledWarnings.push(msg),
        error: vi.fn(),
      },
      processor: async (payload, deps) => {
        if (failStorageOnce) {
          failStorageOnce = false;
          throw new Error('Simulated Silo transient 503');
        }
        return processAdmitCardJob(payload, deps);
      },
    });
    await worker2.waitUntilReady();

    try {
      await vi.waitFor(
        async () => {
          const card = await prisma.admitCard.findFirst({
            where: { applicationId: app1, status: AdmitCardStatus.ISSUED },
          });
          expect(card).not.toBeNull();
        },
        { timeout: 15_000, interval: 200 }
      );
    } finally {
      await worker2.close();
      await queue.close();
    }

    const activeCards = await prisma.admitCard.findMany({
      where: { allocationId: alloc1Id, status: AdmitCardStatus.ISSUED },
    });
    expect(activeCards).toHaveLength(1);
    uploadedObjectKeys.push(activeCards[0].objectKey);

    const trackedJob = await prisma.admitCardJob.findUnique({ where: { id: jobRecord.id } });
    expect(trackedJob?.status).toBe('ISSUED');
    expect(trackedJob?.admitCardId).toBe(activeCards[0].id);
  }, 25_000);
});
