import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app';
import { prisma } from '../config/prisma';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

describe.runIf(RUN_PG)('Deterministic Allocation PostgreSQL Concurrency Tests (exam_ops_db)', () => {
  const ts = Date.now();
  const examId = crypto.randomUUID();
  const testAdminKey = `pg-alloc-admin-key-${ts}`;

  let server: http.Server;
  let baseUrl: string;
  let originalAdminKey: string | undefined;
  let activeCentreAId: string;
  let activeCentreBId: string;
  let inactiveCentreId: string;

  beforeAll(async () => {
    originalAdminKey = process.env.ADMIN_API_KEY;
    process.env.ADMIN_API_KEY = testAdminKey;

    const cInactive = await prisma.examCentre.create({
      data: {
        centreCode: `PG-ALLOC-00-INACTIVE-${ts}`,
        name: 'Inactive Overflow Centre',
        address: '0 Closed Way',
        district: 'North',
        totalCapacity: 100,
        isActive: false,
      },
    });
    inactiveCentreId = cInactive.id;

    const cA = await prisma.examCentre.create({
      data: {
        centreCode: `PG-ALLOC-01-A-${ts}`,
        name: 'Active Centre A',
        address: '1 Main Street',
        district: 'North',
        totalCapacity: 2,
        isActive: true,
      },
    });
    activeCentreAId = cA.id;

    const cB = await prisma.examCentre.create({
      data: {
        centreCode: `PG-ALLOC-02-B-${ts}`,
        name: 'Active Centre B',
        address: '2 Second Street',
        district: 'South',
        totalCapacity: 2,
        isActive: true,
      },
    });
    activeCentreBId = cB.id;

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  beforeEach(async () => {
    await prisma.centreAllocation.deleteMany({ where: { examId } });
  });

  afterAll(async () => {
    await prisma.centreAllocation.deleteMany({ where: { examId } });
    await prisma.examCentre.deleteMany({
      where: { id: { in: [activeCentreAId, activeCentreBId, inactiveCentreId] } },
    });
    await prisma.$disconnect();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    if (originalAdminKey === undefined) {
      delete process.env.ADMIN_API_KEY;
    } else {
      process.env.ADMIN_API_KEY = originalAdminKey;
    }
  });

  it('serializes two concurrent allocation requests competing for limited capacity with zero overbooking', async () => {
    // Total active capacity across A(2) + B(2) is 4 seats.
    // Two concurrent requests each ask for 3 distinct applications (total demand = 6 > 4).
    const batch1 = [
      { applicationId: crypto.randomUUID(), candidateId: crypto.randomUUID() },
      { applicationId: crypto.randomUUID(), candidateId: crypto.randomUUID() },
      { applicationId: crypto.randomUUID(), candidateId: crypto.randomUUID() },
    ];
    const batch2 = [
      { applicationId: crypto.randomUUID(), candidateId: crypto.randomUUID() },
      { applicationId: crypto.randomUUID(), candidateId: crypto.randomUUID() },
      { applicationId: crypto.randomUUID(), candidateId: crypto.randomUUID() },
    ];

    const [res1, res2] = await Promise.all([
      fetch(`${baseUrl}/api/ops/allocations/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-api-key': testAdminKey },
        body: JSON.stringify({ examId, allocations: batch1 }),
      }),
      fetch(`${baseUrl}/api/ops/allocations/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-api-key': testAdminKey },
        body: JSON.stringify({ examId, allocations: batch2 }),
      }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const stored = await prisma.centreAllocation.findMany({ where: { examId } });
    expect(stored).toHaveLength(3);
    expect(stored.every((row) => row.centreId !== inactiveCentreId)).toBe(true);

    // Centre A took first 2 seats (capacity 2), Centre B took 1 seat
    const countA = stored.filter((r) => r.centreId === activeCentreAId).length;
    const countB = stored.filter((r) => r.centreId === activeCentreBId).length;
    expect(countA).toBe(2);
    expect(countB).toBe(1);
  });

  it('rolls back entire transaction on failure with zero partial allocations and enforces PostgreSQL trigger bounds', async () => {
    // Request 5 candidates when total active capacity is 4 -> whole batch rolls back, 0 rows saved
    const tooMany = Array.from({ length: 5 }, () => ({
      applicationId: crypto.randomUUID(),
      candidateId: crypto.randomUUID(),
    }));

    const failRes = await fetch(`${baseUrl}/api/ops/allocations/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-api-key': testAdminKey },
      body: JSON.stringify({ examId, allocations: tooMany }),
    });
    expect(failRes.status).toBe(409);
    expect(await prisma.centreAllocation.count({ where: { examId } })).toBe(0);

    // Direct mid-transaction failure test: insert 1st valid row, fail on 2nd -> 1st rolls back
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.centreAllocation.create({
          data: {
            examId,
            applicationId: crypto.randomUUID(),
            candidateId: crypto.randomUUID(),
            centreId: activeCentreAId,
            seatNumber: 'S-0001',
            rollNumber: `PG-RB-1-${ts}`,
          },
        });
        // Trigger blocks inserting into inactive centre, rolling back the 1st insert too
        await tx.centreAllocation.create({
          data: {
            examId,
            applicationId: crypto.randomUUID(),
            candidateId: crypto.randomUUID(),
            centreId: inactiveCentreId,
            seatNumber: 'S-0001',
            rollNumber: `PG-RB-2-${ts}`,
          },
        });
      })
    ).rejects.toThrow(/inactive centre/i);

    expect(await prisma.centreAllocation.count({ where: { examId } })).toBe(0);

    // Database trigger also blocks direct overbooking beyond totalCapacity (2) even if app check bypassed
    await prisma.centreAllocation.create({
      data: {
        examId,
        applicationId: crypto.randomUUID(),
        candidateId: crypto.randomUUID(),
        centreId: activeCentreAId,
        seatNumber: 'S-0001',
        rollNumber: `PG-TRIG-1-${ts}`,
      },
    });
    await prisma.centreAllocation.create({
      data: {
        examId,
        applicationId: crypto.randomUUID(),
        candidateId: crypto.randomUUID(),
        centreId: activeCentreAId,
        seatNumber: 'S-0002',
        rollNumber: `PG-TRIG-2-${ts}`,
      },
    });
    await expect(
      prisma.centreAllocation.create({
        data: {
          examId,
          applicationId: crypto.randomUUID(),
          candidateId: crypto.randomUUID(),
          centreId: activeCentreAId,
          seatNumber: 'S-0003',
          rollNumber: `PG-TRIG-3-${ts}`,
        },
      })
    ).rejects.toThrow(/capacity.*exceeded/i);
  });

  it('is idempotent on repeated requests and assigns unique sequential seats/rolls across incremental batches', async () => {
    const app1 = { applicationId: crypto.randomUUID(), candidateId: crypto.randomUUID() };
    const app2 = { applicationId: crypto.randomUUID(), candidateId: crypto.randomUUID() };
    const app3 = { applicationId: crypto.randomUUID(), candidateId: crypto.randomUUID() };

    const first = await fetch(`${baseUrl}/api/ops/allocations/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-api-key': testAdminKey },
      body: JSON.stringify({ examId, allocations: [app1, app2] }),
    });
    expect(first.status).toBe(201);
    const firstJson = await first.json();
    expect(firstJson.summary).toEqual({ requested: 2, created: 2, existing: 0 });

    // Repeat with same + 1 new candidate -> preserves existing 2, creates only 1 new in Centre B
    const second = await fetch(`${baseUrl}/api/ops/allocations/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-api-key': testAdminKey },
      body: JSON.stringify({ examId, allocations: [app2, app1, app3] }),
    });
    expect(second.status).toBe(201);
    const secondJson = await second.json();
    expect(secondJson.summary).toEqual({ requested: 3, created: 1, existing: 2 });

    const rolls = secondJson.allocations.map((a: any) => a.rollNumber);
    expect(new Set(rolls).size).toBe(3);

    // Repeat exact same 3 -> 200 OK, 0 created, 3 existing
    const third = await fetch(`${baseUrl}/api/ops/allocations/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-api-key': testAdminKey },
      body: JSON.stringify({ examId, allocations: [app1, app2, app3] }),
    });
    expect(third.status).toBe(200);
    const thirdJson = await third.json();
    expect(thirdJson.summary).toEqual({ requested: 3, created: 0, existing: 3 });
    expect(thirdJson.allocations.map((a: any) => a.rollNumber)).toEqual(rolls);
  });
});
