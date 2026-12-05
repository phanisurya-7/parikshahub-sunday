import { AllocationStatus, Prisma } from '../../generated/prisma';
import { prisma } from '../config/prisma';
import { RunAllocationsInput } from '../validators/allocation.validator';

export const SAFE_ALLOCATION_SELECT = {
  id: true,
  examId: true,
  applicationId: true,
  candidateId: true,
  centreId: true,
  seatNumber: true,
  rollNumber: true,
  allocationStatus: true,
  allocationVersion: true,
  allocatedAt: true,
  createdAt: true,
  updatedAt: true,
  centre: {
    select: {
      id: true,
      centreCode: true,
      name: true,
      district: true,
    },
  },
} as const;

export type SafeAllocation = Prisma.CentreAllocationGetPayload<{
  select: typeof SAFE_ALLOCATION_SELECT;
}>;

export class InsufficientCentreCapacityError extends Error {
  public readonly statusCode = 409;

  constructor(message = 'Insufficient active centre capacity for this allocation batch') {
    super(message);
    this.name = 'InsufficientCentreCapacityError';
  }
}

export class AllocationConflictError extends Error {
  public readonly statusCode = 409;

  constructor(message = 'Allocation conflict detected') {
    super(message);
    this.name = 'AllocationConflictError';
  }
}

interface LockedActiveCentreRow {
  id: string;
  centreCode: string;
  totalCapacity: number;
}

export interface RunAllocationsResult {
  examId: string;
  summary: {
    requested: number;
    created: number;
    existing: number;
  };
  allocations: SafeAllocation[];
}

const MAX_TX_RETRIES = 3;

function formatSeatNumber(seq: number): string {
  return `S-${String(seq).padStart(4, '0')}`;
}

function formatRollNumber(examId: string, seq: number): string {
  const examPrefix = examId.replace(/-/g, '').slice(0, 8).toUpperCase();
  return `EX-${examPrefix}-${String(seq).padStart(6, '0')}`;
}

function parseTrailingNumber(value: string): number {
  const match = /(\d+)$/.exec(value);
  return match ? Number(match[1]) : 0;
}

function isRetryableTxError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
    return true;
  }
  const message = error instanceof Error ? error.message : '';
  return message.includes('40001') || message.includes('40P01');
}

function isTriggerCapacityOrInactiveError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : '';
  const metaMessage =
    error instanceof Prisma.PrismaClientKnownRequestError &&
    typeof error.meta?.message === 'string'
      ? error.meta.message
      : '';
  const combined = `${message} ${metaMessage}`.toLowerCase();
  return (
    (combined.includes('capacity') && combined.includes('exceeded')) ||
    combined.includes('inactive centre')
  );
}

/**
 * Runs deterministic centre allocation for a batch of confirmed applications.
 * Trust boundary: caller is an authenticated admin supplying confirmed (applicationId, candidateId)
 * pairs; Exam Operations Service does not query Application Service DB directly.
 */
export async function runCentreAllocation(
  input: RunAllocationsInput,
  now = new Date()
): Promise<RunAllocationsResult> {
  for (let attempt = 1; attempt <= MAX_TX_RETRIES; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        // Serialize concurrent allocations for the same exam and lock active centres deterministically
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('alloc_exam:' || ${input.examId}::text))`;

        const activeCentres = await tx.$queryRaw<LockedActiveCentreRow[]>`
          SELECT
            id,
            centre_code AS "centreCode",
            total_capacity AS "totalCapacity"
          FROM "exam_centres"
          WHERE is_active = true
          ORDER BY centre_code ASC
          FOR UPDATE
        `;

        const requestedAppIds = input.allocations.map((a) => a.applicationId);

        const existingForRequested = await tx.centreAllocation.findMany({
          where: {
            examId: input.examId,
            applicationId: { in: requestedAppIds },
          },
          select: SAFE_ALLOCATION_SELECT,
        });

        const existingByAppId = new Map<string, SafeAllocation>();
        for (const row of existingForRequested) {
          existingByAppId.set(row.applicationId, row);
        }

        // Reject if an existing allocation belongs to a different candidateId
        for (const reqItem of input.allocations) {
          const existing = existingByAppId.get(reqItem.applicationId);
          if (existing && existing.candidateId !== reqItem.candidateId) {
            throw new AllocationConflictError(
              `Application "${reqItem.applicationId}" is already allocated to a different candidate`
            );
          }
        }

        const pendingItems = input.allocations
          .filter((item) => !existingByAppId.has(item.applicationId))
          .sort((a, b) => a.applicationId.localeCompare(b.applicationId));

        if (pendingItems.length === 0) {
          const existingOrdered = [...existingForRequested].sort((a, b) =>
            a.applicationId.localeCompare(b.applicationId)
          );
          return {
            examId: input.examId,
            summary: {
              requested: input.allocations.length,
              created: 0,
              existing: existingOrdered.length,
            },
            allocations: existingOrdered,
          };
        }

        if (activeCentres.length === 0) {
          throw new InsufficientCentreCapacityError(
            'No active examination centres are available for allocation'
          );
        }

        // Load existing exam allocations to compute exact remaining centre capacity and next seat/roll numbers
        const allExamAllocations = await tx.centreAllocation.findMany({
          where: { examId: input.examId },
          select: {
            centreId: true,
            seatNumber: true,
            rollNumber: true,
            allocationStatus: true,
          },
        });

        const allocatedCountByCentre = new Map<string, number>();
        const maxSeatSeqByCentre = new Map<string, number>();
        let maxRollSeq = 0;

        for (const alloc of allExamAllocations) {
          if (alloc.allocationStatus === AllocationStatus.ALLOCATED) {
            allocatedCountByCentre.set(
              alloc.centreId,
              (allocatedCountByCentre.get(alloc.centreId) ?? 0) + 1
            );
          }
          const seatSeq = parseTrailingNumber(alloc.seatNumber);
          if (seatSeq > (maxSeatSeqByCentre.get(alloc.centreId) ?? 0)) {
            maxSeatSeqByCentre.set(alloc.centreId, seatSeq);
          }
          const rollSeq = parseTrailingNumber(alloc.rollNumber);
          if (rollSeq > maxRollSeq) {
            maxRollSeq = rollSeq;
          }
        }

        const totalRemaining = activeCentres.reduce((sum, centre) => {
          const used = allocatedCountByCentre.get(centre.id) ?? 0;
          return sum + Math.max(0, centre.totalCapacity - used);
        }, 0);

        if (pendingItems.length > totalRemaining) {
          throw new InsufficientCentreCapacityError(
            `Insufficient active centre capacity: need ${pendingItems.length} seats, only ${totalRemaining} remaining`
          );
        }

        // Deterministic assignment: centres sorted by centreCode ASC, candidates sorted by applicationId ASC
        const createdAllocations: SafeAllocation[] = [];
        let centreIdx = 0;

        for (const item of pendingItems) {
          while (centreIdx < activeCentres.length) {
            const c = activeCentres[centreIdx];
            const used = allocatedCountByCentre.get(c.id) ?? 0;
            if (used < c.totalCapacity) {
              break;
            }
            centreIdx += 1;
          }

          if (centreIdx >= activeCentres.length) {
            throw new InsufficientCentreCapacityError();
          }

          const targetCentre = activeCentres[centreIdx];
          const nextUsed = (allocatedCountByCentre.get(targetCentre.id) ?? 0) + 1;
          allocatedCountByCentre.set(targetCentre.id, nextUsed);

          const nextSeatSeq = (maxSeatSeqByCentre.get(targetCentre.id) ?? 0) + 1;
          maxSeatSeqByCentre.set(targetCentre.id, nextSeatSeq);

          maxRollSeq += 1;

          const created = await tx.centreAllocation.create({
            data: {
              examId: input.examId,
              applicationId: item.applicationId,
              candidateId: item.candidateId,
              centreId: targetCentre.id,
              seatNumber: formatSeatNumber(nextSeatSeq),
              rollNumber: formatRollNumber(input.examId, maxRollSeq),
              allocationStatus: AllocationStatus.ALLOCATED,
              allocationVersion: 1,
              allocatedAt: now,
            },
            select: SAFE_ALLOCATION_SELECT,
          });

          createdAllocations.push(created);
        }

        const combined = [...existingForRequested, ...createdAllocations].sort((a, b) =>
          a.applicationId.localeCompare(b.applicationId)
        );

        return {
          examId: input.examId,
          summary: {
            requested: input.allocations.length,
            created: createdAllocations.length,
            existing: existingForRequested.length,
          },
          allocations: combined,
        };
      });
    } catch (error) {
      if (isRetryableTxError(error) && attempt < MAX_TX_RETRIES) {
        continue;
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AllocationConflictError(
          'Concurrent or duplicate allocation constraint conflict detected'
        );
      }
      if (isTriggerCapacityOrInactiveError(error)) {
        throw new InsufficientCentreCapacityError();
      }
      throw error;
    }
  }

  throw new AllocationConflictError('Allocation transaction exhausted retry attempts');
}
