import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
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
    examCode: `EXAM-0${idx}`,
    title: `Government Exam ${idx}`,
    applicationStartDate: '2026-12-01T00:00:00.000Z',
    applicationEndDate: '2026-12-31T23:59:59.000Z',
    applicationFee: `${idx * 500}.00`,
    status: 'OPEN',
  },
});

describe('Phase E Part 1: MyApplicationsPage (/applications, mocked APIs)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows loading spinner, renders all application statuses, and links to exam details', async () => {
    let resolveApps!: (res: Response) => void;
    const appsPromise = new Promise<Response>((resolve) => {
      resolveApps = resolve;
    });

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
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/applications']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Loading your applications...')).toBeTruthy();
    });

    resolveApps(
      new Response(
        JSON.stringify({
          applications: [
            makeApplication(1, 'DRAFT'),
            makeApplication(2, 'PAYMENT_PENDING'),
            makeApplication(3, 'CONFIRMED'),
            makeApplication(4, 'REJECTED'),
            makeApplication(5, 'CANCELLED'),
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await waitFor(() => {
      expect(screen.getByText('APP-2026-0001')).toBeTruthy();
    });

    expect(screen.getByText('Government Exam 1')).toBeTruthy();
    expect(screen.getByText('EXAM-01')).toBeTruthy();
    expect(screen.getByText('₹500.00')).toBeTruthy();

    // Status badges
    expect(screen.getByText('DRAFT')).toBeTruthy();
    expect(screen.getByText('PAYMENT PENDING')).toBeTruthy();
    expect(screen.getByText('CONFIRMED')).toBeTruthy();
    expect(screen.getByText('REJECTED')).toBeTruthy();
    expect(screen.getByText('CANCELLED')).toBeTruthy();

    const detailLinks = screen.getAllByRole('link', { name: 'View Examination' });
    expect(detailLinks[0].getAttribute('href')).toBe('/exams/eeee0001-1111-4111-8111-111111111111');
  });

  it('renders empty state when candidate has zero applications', async () => {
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
      return Promise.resolve(
        new Response(JSON.stringify({ applications: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });

    render(
      <MemoryRouter initialEntries={['/applications']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('No Applications Found')).toBeTruthy();
    });
    expect(
      screen.getByRole('link', { name: 'View Available Examinations' }).getAttribute('href')
    ).toBe('/exams');
  });

  it('renders error banner and retries fetching GET /api/applications/me', async () => {
    let shouldFail = true;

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
      if (shouldFail) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'Database timeout' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ applications: [makeApplication(1, 'CONFIRMED')] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });

    render(
      <MemoryRouter initialEntries={['/applications']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Unable to Load Applications')).toBeTruthy();
    });

    shouldFail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(screen.getByText('APP-2026-0001')).toBeTruthy();
    });
  });

  it('redirects unauthenticated visitors on /applications to /login', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(
      <MemoryRouter initialEntries={['/applications']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Candidate Login' })).toBeTruthy();
    });
  });
});
