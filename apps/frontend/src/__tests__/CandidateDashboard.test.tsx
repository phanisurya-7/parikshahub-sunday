import { render, screen, waitFor, within } from '@testing-library/react';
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

const MOCK_EXAMS = [
  {
    id: 'eeee1111-1111-4111-8111-111111111111',
    examCode: 'GATE-CS-2026',
    title: 'GATE Computer Science 2026',
    description: 'National level engineering exam',
    applicationStartDate: '2026-12-01T00:00:00.000Z',
    applicationEndDate: '2026-12-31T23:59:59.000Z',
    applicationFee: '1500.00',
    status: 'OPEN',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

const MOCK_APPLICATIONS = [
  {
    id: 'aaaa1111-1111-4111-8111-111111111111',
    candidateId: MOCK_CANDIDATE.id,
    examId: MOCK_EXAMS[0].id,
    applicationNumber: 'APP-2026-AAAA1111',
    status: 'CONFIRMED',
    createdAt: '2026-12-05T12:00:00.000Z',
    updatedAt: '2026-12-05T12:05:00.000Z',
    exam: {
      id: MOCK_EXAMS[0].id,
      examCode: 'GATE-CS-2026',
      title: 'GATE Computer Science 2026',
      applicationStartDate: '2026-12-01T00:00:00.000Z',
      applicationEndDate: '2026-12-31T23:59:59.000Z',
      applicationFee: '1500.00',
      status: 'OPEN',
    },
  },
  {
    id: 'aaaa2222-2222-4222-8222-222222222222',
    candidateId: MOCK_CANDIDATE.id,
    examId: 'eeee2222-2222-4222-8222-222222222222',
    applicationNumber: 'APP-2026-BBBB2222',
    status: 'PAYMENT_PENDING',
    createdAt: '2026-12-05T13:00:00.000Z',
    updatedAt: '2026-12-05T13:00:00.000Z',
    exam: {
      id: 'eeee2222-2222-4222-8222-222222222222',
      examCode: 'UPSC-CSE-2026',
      title: 'Civil Services Preliminary 2026',
      applicationStartDate: '2026-12-01T00:00:00.000Z',
      applicationEndDate: '2026-12-30T23:59:59.000Z',
      applicationFee: '100.00',
      status: 'OPEN',
    },
  },
];

describe('CandidateDashboard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('displays loading spinner while fetching, then renders actual candidate name, stats, exams, applications, and quick navigation', async () => {
    let resolveApps!: (value: Response) => void;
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
      if (url.includes('/api/exams')) {
        return Promise.resolve(
          new Response(JSON.stringify({ exams: MOCK_EXAMS }), {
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
      <MemoryRouter initialEntries={['/dashboard']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Loading your dashboard summary...')).toBeTruthy();
    });

    resolveApps(
      new Response(JSON.stringify({ applications: MOCK_APPLICATIONS }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await waitFor(() => {
      expect(screen.getByText('Welcome, Asha Verma')).toBeTruthy();
      expect(screen.getByText('APP-2026-AAAA1111')).toBeTruthy();
    });

    const statsSection = screen.getByRole('region', { name: 'Application Statistics' });
    expect(within(statsSection).getByText('Total Applications')).toBeTruthy();
    expect(within(statsSection).getByText('2')).toBeTruthy();
    expect(within(statsSection).getByText('Confirmed Applications')).toBeTruthy();
    expect(within(statsSection).getByText('Pending Applications')).toBeTruthy();
    expect(within(statsSection).getAllByText('1').length).toBe(3);

    expect(screen.getByText('APP-2026-BBBB2222')).toBeTruthy();
    expect(screen.getByText('PAYMENT PENDING')).toBeTruthy();
    expect(screen.getByText('Civil Services Preliminary 2026')).toBeTruthy();
    expect(screen.getByText('Quick Navigation')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Fee Payments/ })).toBeTruthy();
  });

  it('renders empty states when candidate has zero applications and zero open exams', async () => {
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
      if (url.includes('/api/exams')) {
        return Promise.resolve(
          new Response(JSON.stringify({ exams: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/applications/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ applications: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('No Applications Yet')).toBeTruthy();
      expect(screen.getByText('No Open Examinations')).toBeTruthy();
    });
  });

  it('displays error banners cleanly when dashboard API requests fail', async () => {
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
      if (url.includes('/api/exams')) {
        return Promise.resolve(
          new Response(JSON.stringify({ exams: MOCK_EXAMS }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/applications/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'Database unavailable' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Could Not Load All Dashboard Data')).toBeTruthy();
      expect(screen.getByText('Applications Unavailable')).toBeTruthy();
    });

    // Open exams section still renders despite applications error
    expect(screen.getByText('GATE Computer Science 2026')).toBeTruthy();
  });
});
