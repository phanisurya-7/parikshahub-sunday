import http from 'http';
import { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { prisma } from '../config/prisma';

const RUN_PG = process.env.RUN_PG_TESTS === 'true';

describe.runIf(RUN_PG)('Centre Management PostgreSQL Integration Tests (exam_ops_db)', () => {
  const ts = Date.now();
  const codeA = `PG-CEN-A-${ts}`;
  const codeB = `PG-CEN-B-${ts}`;
  const districtA = `District-Alpha-${ts}`;
  const districtB = `District-Beta-${ts}`;

  let server: http.Server;
  let baseUrl: string;
  let originalAdminKey: string | undefined;
  const testAdminKey = `pg-centre-admin-key-${ts}`;

  beforeAll(async () => {
    originalAdminKey = process.env.ADMIN_API_KEY;
    process.env.ADMIN_API_KEY = testAdminKey;

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await prisma.examCentre.deleteMany({
      where: { centreCode: { in: [codeA.toUpperCase(), codeB.toUpperCase()] } },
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

  it('persists centres in exam_ops_db, enforces unique centreCode at DB level, and filters by district and isActive', async () => {
    // 1. Create active centre in District Alpha
    const createA = await fetch(`${baseUrl}/api/ops/centres`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-admin-api-key': testAdminKey,
      },
      body: JSON.stringify({
        centreCode: codeA.toLowerCase(),
        name: 'Alpha Polytechnic Institute',
        address: '101 Knowledge Park',
        district: districtA,
        totalCapacity: 450,
        isActive: true,
      }),
    });
    expect(createA.status).toBe(201);
    const bodyA = await createA.json();
    expect(bodyA.centre.centreCode).toBe(codeA.toUpperCase());

    // 2. Duplicate centreCode triggers 409 via PostgreSQL unique constraint
    const dupA = await fetch(`${baseUrl}/api/ops/centres`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-admin-api-key': testAdminKey,
      },
      body: JSON.stringify({
        centreCode: codeA.toUpperCase(),
        name: 'Duplicate Alpha',
        address: '102 Knowledge Park',
        district: districtA,
        totalCapacity: 200,
      }),
    });
    expect(dupA.status).toBe(409);

    // 3. Create inactive centre in District Beta
    const createB = await fetch(`${baseUrl}/api/ops/centres`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-admin-api-key': testAdminKey,
      },
      body: JSON.stringify({
        centreCode: codeB,
        name: 'Beta Secondary School',
        address: '202 Station Road',
        district: districtB,
        totalCapacity: 180,
        isActive: false,
      }),
    });
    expect(createB.status).toBe(201);

    // 4. Filter by district (case-insensitive) & isActive
    const filterAlphaActive = await fetch(
      `${baseUrl}/api/ops/centres?district=${encodeURIComponent(districtA.toLowerCase())}&isActive=true`
    );
    expect(filterAlphaActive.status).toBe(200);
    const alphaBody = await filterAlphaActive.json();
    expect(alphaBody.centres).toHaveLength(1);
    expect(alphaBody.centres[0].centreCode).toBe(codeA.toUpperCase());

    const filterBetaInactive = await fetch(
      `${baseUrl}/api/ops/centres?district=${encodeURIComponent(districtB)}&isActive=false`
    );
    expect(filterBetaInactive.status).toBe(200);
    const betaBody = await filterBetaInactive.json();
    expect(betaBody.centres).toHaveLength(1);
    expect(betaBody.centres[0].centreCode).toBe(codeB.toUpperCase());

    const filterAlphaInactive = await fetch(
      `${baseUrl}/api/ops/centres?district=${encodeURIComponent(districtA)}&isActive=false`
    );
    expect(filterAlphaInactive.status).toBe(200);
    expect((await filterAlphaInactive.json()).centres).toHaveLength(0);
  });
});
