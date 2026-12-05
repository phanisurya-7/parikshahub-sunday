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

const OPEN_EXAM = {
  id: 'eeee1111-1111-4111-8111-111111111111',
  examCode: 'GATE-CS-2026',
  title: 'GATE Computer Science 2026',
  description: 'National level engineering entrance exam',
  applicationStartDate: new Date(Date.now() - 86400_000).toISOString(),
  applicationEndDate: new Date(Date.now() + 7 * 86400_000).toISOString(),
  applicationFee: '1500.00',
  status: 'OPEN',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const CLOSED_EXAM = {
  id: 'eeee2222-2222-4222-8222-222222222222',
  examCode: 'OLD-EXAM-2025',
  title: 'Archived Examination 2025',
  description: 'Closed examination cycle',
  applicationStartDate: '2025-01-01T00:00:00.000Z',
  applicationEndDate: '2025-02-01T00:00:00.000Z',
  applicationFee: '500.00',
  status: 'CLOSED',
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-02-02T00:00:00.000Z',
};

describe('Phase D Part 2: Examinations & Application Submission (mocked APIs)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows loading state, renders only OPEN exams, supports search, and handles empty/error retry states', async () => {
    let resolveExams!: (res: Response) => void;
    let shouldFail = true;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'Authentication required' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/exams')) {
        if (shouldFail) {
          return new Promise<Response>((resolve) => {
            resolveExams = resolve;
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify({ exams: [OPEN_EXAM, CLOSED_EXAM] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/exams']}>
        <App />
      </MemoryRouter>
    );

    expect(screen.getByText('Loading available examinations...')).toBeTruthy();

    resolveExams(
      new Response(JSON.stringify({ error: 'Server error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await waitFor(() => {
      expect(screen.getByText('Unable to Load Examinations')).toBeTruthy();
    });

    shouldFail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(screen.getByText('GATE Computer Science 2026')).toBeTruthy();
    });

    // Only OPEN exams shown; CLOSED exam filtered out
    expect(screen.queryByText('Archived Examination 2025')).toBeNull();
    expect(screen.getByText('GATE-CS-2026')).toBeTruthy();
    expect(screen.getByText('₹1500.00')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View Details' }).getAttribute('href')).toBe(
      `/exams/${OPEN_EXAM.id}`
    );

    // Search filter + empty match
    fireEvent.change(screen.getByPlaceholderText('Search by examination title or code...'), {
      target: { value: 'NONEXISTENT' },
    });
    expect(screen.getByText('No Matching Examinations')).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('shows empty state when zero open examinations are returned', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'Authentication required' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ exams: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });

    render(
      <MemoryRouter initialEntries={['/exams']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('No Open Examinations Available')).toBeTruthy();
    });
  });

  it('renders examination details and clearly indicates closed window state', async () => {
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
      if (url.includes(`/api/exams/${CLOSED_EXAM.id}`)) {
        return Promise.resolve(
          new Response(JSON.stringify({ exam: CLOSED_EXAM }), {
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
      <MemoryRouter initialEntries={[`/exams/${CLOSED_EXAM.id}`]}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Archived Examination 2025' })).toBeTruthy();
    });

    expect(screen.getByText('Applications Closed')).toBeTruthy();
    const applyBtn = screen.getByRole('button', { name: 'Apply Now' }) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
  });

  it('submits application with only examId, prevents duplicate clicks while pending, and refreshes applications', async () => {
    let createdApp: any = null;
    let resolveApply!: (res: Response) => void;
    let postCallCount = 0;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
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
          new Response(JSON.stringify({ exams: [OPEN_EXAM] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/applications/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ applications: createdApp ? [createdApp] : [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.endsWith('/api/applications') && init?.method === 'POST') {
        postCallCount += 1;
        return new Promise<Response>((resolve) => {
          resolveApply = resolve;
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/exams']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Apply Now' })).toBeTruthy();
    });

    const applyBtn = screen.getByRole('button', { name: 'Apply Now' }) as HTMLButtonElement;
    fireEvent.click(applyBtn);

    // Button becomes disabled while pending; second click is ignored
    const pendingBtn = screen.getByRole('button', { name: 'Applying...' }) as HTMLButtonElement;
    expect(pendingBtn.disabled).toBe(true);
    fireEvent.click(pendingBtn);
    expect(postCallCount).toBe(1);

    // Verify request body never contains candidateId
    const postCall = fetchSpy.mock.calls.find(
      ([u, opts]) => String(u).endsWith('/api/applications') && opts?.method === 'POST'
    );
    expect(postCall?.[1]?.credentials).toBe('include');
    expect(JSON.parse(String(postCall?.[1]?.body))).toEqual({ examId: OPEN_EXAM.id });

    createdApp = {
      id: 'aaaa1111-1111-4111-8111-111111111111',
      candidateId: MOCK_CANDIDATE.id,
      examId: OPEN_EXAM.id,
      applicationNumber: 'APP-2026-NEW99999',
      status: 'DRAFT',
      createdAt: '2026-12-05T16:00:00.000Z',
      updatedAt: '2026-12-05T16:00:00.000Z',
      exam: {
        id: OPEN_EXAM.id,
        examCode: OPEN_EXAM.examCode,
        title: OPEN_EXAM.title,
        applicationStartDate: OPEN_EXAM.applicationStartDate,
        applicationEndDate: OPEN_EXAM.applicationEndDate,
        applicationFee: OPEN_EXAM.applicationFee,
        status: 'OPEN',
      },
    };

    resolveApply(
      new Response(
        JSON.stringify({
          message: 'Application created successfully',
          application: createdApp,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await waitFor(() => {
      expect(screen.getByText('Application Submitted')).toBeTruthy();
      expect(screen.getAllByText(/APP-2026-NEW99999/).length).toBeGreaterThanOrEqual(2);
      expect(screen.getByRole('button', { name: 'Already Applied' })).toBeTruthy();
    });

    // Status reflects backend DRAFT, never CONFIRMED
    expect(screen.queryByText('CONFIRMED')).toBeNull();
  });

  it('handles 409 duplicate application and 400 closed/unavailable exam responses cleanly', async () => {
    let nextStatus = 409;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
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
          new Response(JSON.stringify({ exams: [OPEN_EXAM] }), {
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
      if (url.endsWith('/api/applications') && init?.method === 'POST') {
        if (nextStatus === 409) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'You have already applied for this exam' }), {
              status: 409,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: 'Application window for this exam has closed' }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/exams']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Apply Now' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Apply Now' }));
    await waitFor(() => {
      expect(screen.getByText('Already Applied')).toBeTruthy();
      expect(screen.getByText('You have already applied for this exam')).toBeTruthy();
    });

    nextStatus = 400;
    fireEvent.click(screen.getByRole('button', { name: 'Apply Now' }));
    await waitFor(() => {
      expect(screen.getByText('Examination Unavailable')).toBeTruthy();
      expect(screen.getByText('Application window for this exam has closed')).toBeTruthy();
    });
  });
});
