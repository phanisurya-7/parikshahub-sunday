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

describe('LoginPage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('logs in via POST /api/auth/login, refreshes /api/auth/me, avoids localStorage, and redirects to /dashboard', async () => {
    let loggedIn = false;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/auth/login')) {
        loggedIn = true;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              message: 'Login successful',
              candidate: MOCK_CANDIDATE,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      if (url.includes('/api/auth/me')) {
        if (!loggedIn) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'Authentication required' }), {
              status: 401,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        }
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
      <MemoryRouter initialEntries={['/login']}>
        <App />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'asha.verma@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'StrongPassword123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In to Dashboard' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Candidate Dashboard' })).toBeTruthy();
      expect(screen.getByText('Welcome, Asha Verma')).toBeTruthy();
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/login'),
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
      })
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/me'),
      expect.objectContaining({
        credentials: 'include',
      })
    );
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('displays error banner when backend rejects incorrect credentials (401)', async () => {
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
        new Response(
          JSON.stringify({
            error: 'Invalid email or password',
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        )
      );
    });

    render(
      <MemoryRouter initialEntries={['/login']}>
        <App />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'asha.verma@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'WrongPassword' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In to Dashboard' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Invalid email or password');
    });
  });

  it('validates email and password client-side and supports show/hide password toggle', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(
      <MemoryRouter initialEntries={['/login']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/auth/me'),
        expect.any(Object)
      );
    });

    const passwordInput = screen.getByLabelText('Password') as HTMLInputElement;
    expect(passwordInput.type).toBe('password');

    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(passwordInput.type).toBe('text');

    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(passwordInput.type).toBe('password');

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'bad-email' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In to Dashboard' }));

    expect(screen.getByText('Please enter a valid email address')).toBeTruthy();
    expect(screen.getByText('Password is required')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/login'),
      expect.any(Object)
    );
  });
});
