import crypto from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../config/prisma';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

describe.runIf(RUN_PG)('Exam Operations DB (exam_ops_db) schema constraints', () => {
  const ts = Date.now();
  const examId = crypto.randomUUID();
  const appId1 = crypto.randomUUID();
  const appId2 = crypto.randomUUID();
  const candidateId = crypto.randomUUID();

  let centreId: string;
  let allocationId: string;

  beforeAll(async () => {
    const centre = await prisma.examCentre.create({
      data: {
        centreCode: `CEN-${ts}`,
        name: 'Test Exam Centre',
        address: '100 Civic Center Road',
        district: 'Central Delhi',
        totalCapacity: 120,
      },
    });
    centreId = centre.id;

    const alloc = await prisma.centreAllocation.create({
      data: {
        examId,
        applicationId: appId1,
        candidateId,
        centreId,
        seatNumber: 'S-01',
        rollNumber: `ROLL-${ts}-1`,
      },
    });
    allocationId = alloc.id;
  });

  afterAll(async () => {
    await prisma.processedEvent.deleteMany({
      where: { consumerName: `test-consumer-${ts}` },
    });
    await prisma.admitCard.deleteMany({ where: { examId } });
    await prisma.centreAllocation.deleteMany({ where: { examId } });
    if (centreId) {
      await prisma.examCentre.deleteMany({ where: { id: centreId } });
    }
    await prisma.examRef.deleteMany({ where: { sourceExamId: examId } });
    await prisma.$disconnect();
  });

  it('enforces unique constraints across ExamRef, ExamCentre, CentreAllocation, AdmitCard, and ProcessedEvent', async () => {
    // 1. Unique sourceExamId on ExamRef
    await prisma.examRef.create({
      data: {
        sourceExamId: examId,
        examCode: `EX-${ts}`,
        title: 'Test Exam Projection',
        status: 'OPEN',
      },
    });
    await expect(
      prisma.examRef.create({
        data: {
          sourceExamId: examId,
          examCode: `EX-${ts}-DUP`,
          title: 'Duplicate Source Exam',
          status: 'OPEN',
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });

    // 2. Unique centreCode on ExamCentre & positive capacity check
    await expect(
      prisma.examCentre.create({
        data: {
          centreCode: `CEN-${ts}`,
          name: 'Dup Centre',
          address: 'Dup Address',
          district: 'Central Delhi',
          totalCapacity: 50,
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });

    await expect(
      prisma.examCentre.create({
        data: {
          centreCode: `CEN-ZERO-${ts}`,
          name: 'Zero Capacity Centre',
          address: 'Zero St',
          district: 'Central Delhi',
          totalCapacity: 0,
        },
      })
    ).rejects.toThrow();

    // 3. Unique (examId, applicationId)
    await expect(
      prisma.centreAllocation.create({
        data: {
          examId,
          applicationId: appId1,
          candidateId,
          centreId,
          seatNumber: 'S-02',
          rollNumber: `ROLL-${ts}-2`,
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });

    // 4. Unique (examId, centreId, seatNumber)
    await expect(
      prisma.centreAllocation.create({
        data: {
          examId,
          applicationId: appId2,
          candidateId,
          centreId,
          seatNumber: 'S-01',
          rollNumber: `ROLL-${ts}-3`,
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });

    // 5. Unique (examId, rollNumber)
    await expect(
      prisma.centreAllocation.create({
        data: {
          examId,
          applicationId: appId2,
          candidateId,
          centreId,
          seatNumber: 'S-03',
          rollNumber: `ROLL-${ts}-1`,
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });

    // 6. Unique (allocationId, version) on AdmitCard
    await prisma.admitCard.create({
      data: {
        allocationId,
        applicationId: appId1,
        candidateId,
        examId,
        version: 1,
        objectKey: `admit-cards/${examId}/${appId1}-v1.pdf`,
        checksumSha256: 'a'.repeat(64),
      },
    });
    await expect(
      prisma.admitCard.create({
        data: {
          allocationId,
          applicationId: appId1,
          candidateId,
          examId,
          version: 1,
          objectKey: `admit-cards/${examId}/${appId1}-v1-dup.pdf`,
          checksumSha256: 'b'.repeat(64),
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });

    // 7. Unique (eventId, consumerName) on ProcessedEvent
    const evtId = crypto.randomUUID();
    await prisma.processedEvent.create({
      data: {
        eventId: evtId,
        consumerName: `test-consumer-${ts}`,
      },
    });
    await expect(
      prisma.processedEvent.create({
        data: {
          eventId: evtId,
          consumerName: `test-consumer-${ts}`,
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});
