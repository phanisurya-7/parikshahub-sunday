import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import App from '../App';

describe('LandingPage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('displays hero section, trust indicators, open exams preview, and Connected health status', async () => {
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
      if (url.includes('/api/health')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              status: 'ok',
              project: 'ParikshaHub',
              timestamp: '2026-12-05T12:00:00.000Z',
              services: {
                backend: { status: 'up', detail: 'Express server running' },
                postgres: { status: 'up', detail: 'PostgreSQL connected' },
                redis: { status: 'up', detail: 'Redis responded: PONG' },
                minio: { status: 'up', detail: 'Bucket "parikshahub-uploads" ready' },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      if (url.includes('/api/exams')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              exams: [
                {
                  id: 'eeee1111-1111-4111-8111-111111111111',
                  examCode: 'GATE-CS-2026',
                  title: 'GATE Computer Science 2026',
                  description: 'Engineering entrance exam',
                  applicationStartDate: '2026-12-01T00:00:00.000Z',
                  applicationEndDate: '2026-12-31T23:59:59.000Z',
                  applicationFee: '1500.00',
                  status: 'OPEN',
                  createdAt: '2026-12-01T00:00:00.000Z',
                  updatedAt: '2026-12-01T00:00:00.000Z',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>
    );

    expect(
      screen.getByRole('heading', { name: 'Apply for Government Examinations Online' })
    ).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Register as Candidate' }).length).toBeGreaterThanOrEqual(
      1
    );
    expect(screen.getAllByRole('link', { name: 'Candidate Login' }).length).toBeGreaterThanOrEqual(1);

    expect(screen.getByText('Secure & Reliable')).toBeTruthy();
    expect(screen.getByText('Digital Payment')).toBeTruthy();
    expect(screen.getByText('Pay Examination Fee')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText('Connected')).toBeTruthy();
      expect(screen.getByText('GATE Computer Science 2026')).toBeTruthy();
    });

    expect(screen.getByText('PostgreSQL connected')).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/health'),
      expect.objectContaining({ credentials: 'include' })
    );
  });

  it('displays Disconnected status and empty exam state when backend requests fail', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network error'));

    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Disconnected')).toBeTruthy();
      expect(screen.getByText('No Open Examinations Right Now')).toBeTruthy();
    });

    expect(screen.getByRole('alert').textContent).toContain('Network error');
  });
});
