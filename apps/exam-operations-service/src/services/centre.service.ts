import { Prisma } from '../../generated/prisma';
import { prisma } from '../config/prisma';
import { CreateCentreInput, ListCentresFilter } from '../validators/centre.validator';

export const SAFE_CENTRE_SELECT = {
  id: true,
  centreCode: true,
  name: true,
  address: true,
  district: true,
  totalCapacity: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type SafeCentre = Prisma.ExamCentreGetPayload<{ select: typeof SAFE_CENTRE_SELECT }>;

export class DuplicateCentreCodeError extends Error {
  public readonly statusCode = 409;

  constructor(message = 'A centre with this centreCode already exists') {
    super(message);
    this.name = 'DuplicateCentreCodeError';
  }
}

/**
 * Creates an examination centre inside exam_ops_db, relying on the database
 * unique constraint on centre_code to reject duplicates.
 */
export async function createCentre(input: CreateCentreInput): Promise<SafeCentre> {
  try {
    return await prisma.examCentre.create({
      data: {
        centreCode: input.centreCode,
        name: input.name,
        address: input.address,
        district: input.district,
        totalCapacity: input.totalCapacity,
        isActive: input.isActive ?? true,
      },
      select: SAFE_CENTRE_SELECT,
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new DuplicateCentreCodeError();
    }
    throw error;
  }
}

/**
 * Lists examination centres filtered optionally by district (case-insensitive)
 * and active status.
 */
export async function listCentres(filter: ListCentresFilter = {}): Promise<SafeCentre[]> {
  const where: Prisma.ExamCentreWhereInput = {};

  if (filter.district !== undefined) {
    where.district = {
      equals: filter.district,
      mode: 'insensitive',
    };
  }

  if (filter.isActive !== undefined) {
    where.isActive = filter.isActive;
  }

  return prisma.examCentre.findMany({
    where,
    orderBy: [{ district: 'asc' }, { centreCode: 'asc' }],
    select: SAFE_CENTRE_SELECT,
  });
}
