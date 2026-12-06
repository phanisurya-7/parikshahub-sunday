import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';

const MOCK_CANDIDATE = {
  id: '11111111-1111-4111-8111-111111111111',
  fullName: 'Asha Verma',
  email: 'asha.verma@example.com',
  phone: '+91 9876543210',
  dateOfBirth: '2001-05-14T00:00:00.000Z',
  createdAt: '2026-12-05T15:00:00.000Z',
  updatedAt: '2026-12-05T15:00:00.000Z',
};

const makeApplication = (
  idx: number,
  status: 'DRAFT' | 'PAYMENT_PENDING' | 'CONFIRMED' | 'REJECTED' | 'CANCELLED'
) => ({
  id: `aaaa000${idx}-1111-4111-8111-111111111111`,
  candidateId: MOCK_CANDIDATE.id,
  examId: `eeee000${idx}-1111-4111-8111-111111111111`,
  applicationNumber: `APP-2026-000${idx}`,
  status,
  createdAt: '2026-12-05T12:00:00.000Z',
  updatedAt: '2026-12-05T12:00:00.000Z',
  exam: {
    id: `eeee000${idx}-1111-4111-8111-111111111111`,
    examCode: `CCSE-0${idx}`,
    title: `Combined Civil Services Exam ${idx}`,
    applicationStartDate: '2026-12-01T00:00:00.000Z',
    applicationEndDate: '2026-12-31T23:59:59.000Z',
    applicationFee: '500.00',
    status: 'OPEN',
  },
});

const makeIssuedAdmitCard = (appId: string, examId: string, status: 'ISSUED' | 'REVOKED' = 'ISSUED') => ({
  admitCard: {
    id: `card-${appId}`,
    applicationId: appId,
    examId,
    version: 2,
    status,
    checksumSha256: 'a'.repeat(64),
    issuedAt: '2026-12-06T10:30:00.000Z',
    rollNumber: `ROLL-${appId.slice(7, 8)}001`,
    seatNumber: 14,
    centre: {
      centreCode: 'DEL-01',
      name: 'Central Public School',
      district: 'New Delhi',
    },
    downloadPath: `/api/ops/admit-cards/${appId}/download`,
  },
});

describe('Candidate AdmitCardsPage (/admit-cards)', () => {
  const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalCreateObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL);
    } else {
      delete (URL as unknown as Record<string, unknown>).createObjectURL;
    }
    if (originalRevokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL);
    } else {
      delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
  });

  it('displays issued, pending, revoked, and error states cleanly and skips non-confirmed applications', async () => {
    const appIssued = makeApplication(1, 'CONFIRMED');
    const appPending = makeApplication(2, 'CONFIRMED');
    const appRevoked = makeApplication(3, 'CONFIRMED');
    const appError = makeApplication(4, 'CONFIRMED');
    const appDraft = makeApplication(5, 'DRAFT');

    let resolveApps!: (res: Response) => void;
    const appsPromise = new Promise<Response>((resolve) => {
      resolveApps = resolve;
    });

    const requestedOpsUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ candidate: MOCK_CANDIDATE }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/applications/me')) {
        return appsPromise;
      }
      if (url.includes('/api/ops/admit-cards/')) {
        requestedOpsUrls.push(url);
        if (url.endsWith(appIssued.id)) {
          return Promise.resolve(
            new Response(
              JSON.stringify(makeIssuedAdmitCard(appIssued.id, appIssued.examId, 'ISSUED')),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          );
        }
        if (url.endsWith(appPending.id)) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'Issued admit card not found for this application' }), {
              status: 404,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        }
        if (url.endsWith(appRevoked.id)) {
          return Promise.resolve(
            new Response(
              JSON.stringify(makeIssuedAdmitCard(appRevoked.id, appRevoked.examId, 'REVOKED')),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          );
        }
        if (url.endsWith(appError.id)) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'Exam Operations service unavailable' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        }
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/admit-cards']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Loading your admit cards...')).toBeTruthy();
    });

    resolveApps(
      new Response(
        JSON.stringify({
          applications: [appIssued, appPending, appRevoked, appError, appDraft],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await waitFor(() => {
      expect(screen.getByText('ROLL-1001')).toBeTruthy();
    });

    // Only CONFIRMED applications should query the admit-card metadata endpoint
    expect(requestedOpsUrls).toHaveLength(4);
    expect(requestedOpsUrls.some((u) => u.includes(appDraft.id))).toBe(false);

    // Issued card details + single Download PDF button (revoked must NOT offer download)
    const downloadButtons = screen.getAllByRole('button', { name: 'Download PDF' });
    expect(downloadButtons).toHaveLength(1);
    expect(screen.getAllByText('Central Public School (DEL-01), New Delhi')).toHaveLength(2);
    expect(screen.getAllByText('v2')).toHaveLength(2);
    expect(screen.getAllByText('14')).toHaveLength(2);

    // Pending state
    expect(screen.getByText('Admit card not yet issued')).toBeTruthy();

    // Revoked state
    expect(screen.getByText('Admit Card Revoked')).toBeTruthy();
    expect(
      screen.getByText('This admit card has been revoked and is not available for download.')
    ).toBeTruthy();

    // API error state
    expect(screen.getByText('Unable to Retrieve Admit Card')).toBeTruthy();
    expect(screen.getByText('Exam Operations service unavailable')).toBeTruthy();
  });

  it('downloads authenticated application/pdf Blob with credentials: include', async () => {
    const appIssued = makeApplication(1, 'CONFIRMED');
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4

    const createObjectUrlMock = vi
      .fn()
      .mockReturnValue('blob:http://localhost:5173/mock-admit-card');
    const revokeObjectUrlMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectUrlMock,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectUrlMock,
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ candidate: MOCK_CANDIDATE }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/applications/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ applications: [appIssued] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.endsWith(`/api/ops/admit-cards/${appIssued.id}`)) {
        return Promise.resolve(
          new Response(
            JSON.stringify(makeIssuedAdmitCard(appIssued.id, appIssued.examId, 'ISSUED')),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      if (url.endsWith(`/api/ops/admit-cards/${appIssued.id}/download`)) {
        return Promise.resolve(
          new Response(pdfBytes, {
            status: 200,
            headers: {
              'Content-Type': 'application/pdf',
              'Content-Disposition': 'attachment; filename="admit-card-ROLL-1001-v2.pdf"',
              'X-Admit-Card-Version': '2',
            },
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/admit-cards']}>
        <App />
      </MemoryRouter>
    );

    const downloadBtn = await screen.findByRole('button', { name: 'Download PDF' });
    fireEvent.click(downloadBtn);

    await waitFor(() => {
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
    });

    const downloadCall = fetchSpy.mock.calls.find(([url]) =>
      String(url).endsWith(`/api/ops/admit-cards/${appIssued.id}/download`)
    );
    expect(downloadCall).toBeTruthy();
    expect(downloadCall?.[1]).toMatchObject({
      method: 'GET',
      credentials: 'include',
    });

    const createdBlob = createObjectUrlMock.mock.calls[0][0] as Blob;
    expect(createdBlob).toBeInstanceOf(Blob);
    expect(createdBlob.type).toBe('application/pdf');
    expect(createdBlob.size).toBe(pdfBytes.length);

    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlMock).toHaveBeenCalledWith('blob:http://localhost:5173/mock-admit-card');
  });

  it('displays download failure error banner when PDF endpoint errors or returns non-PDF', async () => {
    const appIssued = makeApplication(1, 'CONFIRMED');
    let mode: 'http-error' | 'wrong-type' = 'http-error';

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ candidate: MOCK_CANDIDATE }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/applications/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ applications: [appIssued] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.endsWith(`/api/ops/admit-cards/${appIssued.id}`)) {
        return Promise.resolve(
          new Response(
            JSON.stringify(makeIssuedAdmitCard(appIssued.id, appIssued.examId, 'ISSUED')),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      if (url.endsWith(`/api/ops/admit-cards/${appIssued.id}/download`)) {
        if (mode === 'http-error') {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'Admit card PDF checksum mismatch' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        }
        return Promise.resolve(
          new Response('<html>Error</html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/admit-cards']}>
        <App />
      </MemoryRouter>
    );

    const downloadBtn = await screen.findByRole('button', { name: 'Download PDF' });
    fireEvent.click(downloadBtn);

    await waitFor(() => {
      expect(screen.getByText('PDF Download Failed')).toBeTruthy();
      expect(screen.getByText('Admit card PDF checksum mismatch')).toBeTruthy();
    });

    mode = 'wrong-type';
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));

    await waitFor(() => {
      expect(
        screen.getByText('Unexpected response format received instead of an admit card PDF.')
      ).toBeTruthy();
    });
  });

  it('shows empty state when candidate has zero confirmed applications and redirects guests to /login', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ candidate: MOCK_CANDIDATE }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/applications/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ applications: [makeApplication(1, 'PAYMENT_PENDING')] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/admit-cards']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('No Confirmed Applications Found')).toBeTruthy();
    });
    unmount();

    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(
      <MemoryRouter initialEntries={['/admit-cards']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Candidate Login' })).toBeTruthy();
    });
  });
});
