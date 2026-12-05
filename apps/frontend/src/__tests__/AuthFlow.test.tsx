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

describe('Phase C: AuthContext, ProtectedRoute & Logout', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('restores session via GET /api/auth/me and grants access to protected /dashboard', async () => {
    let resolveMe!: (value: Response) => void;
    const mePromise = new Promise<Response>((resolve) => {
      resolveMe = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return mePromise;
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

    expect(screen.getByText('Verifying your session...')).toBeTruthy();

    resolveMe(
      new Response(JSON.stringify({ candidate: MOCK_CANDIDATE }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Candidate Dashboard' })).toBeTruthy();
      expect(screen.getByText('Welcome, Asha Verma')).toBeTruthy();
      expect(screen.getByText('No Applications Yet')).toBeTruthy();
    });
  });

  it('redirects unauthenticated or expired sessions on /dashboard to /login', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Invalid or expired authentication token' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Candidate Login' })).toBeTruthy();
    });
  });

  it('handles network errors during session restoration safely by redirecting to /login', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Network down'));

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Candidate Login' })).toBeTruthy();
    });
  });

  it('logs out via POST /api/auth/logout, clears candidate state, and redirects to /login', async () => {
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
      if (url.includes('/api/auth/logout')) {
        return Promise.resolve(
          new Response(JSON.stringify({ message: 'Logged out successfully' }), {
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
      expect(screen.getByText('Welcome, Asha Verma')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Logout' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Candidate Login' })).toBeTruthy();
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/logout'),
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
      })
    );
  });
});
