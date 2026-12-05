import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import App from '../App';

const INITIAL_CANDIDATE = {
  id: '11111111-1111-4111-8111-111111111111',
  fullName: 'Asha Verma',
  email: 'asha.verma@example.com',
  phone: '+91 9876543210',
  dateOfBirth: '2001-05-14T00:00:00.000Z',
  createdAt: '2026-12-05T15:00:00.000Z',
  updatedAt: '2026-12-05T15:00:00.000Z',
};

describe('Phase E Part 2: ProfilePage (/profile, mocked APIs)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads and displays candidate profile with read-only email and ID', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      if (String(input).includes('/api/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ candidate: INITIAL_CANDIDATE }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${input}`));
    });

    render(
      <MemoryRouter initialEntries={['/profile']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Candidate Profile')).toBeTruthy();
    });

    expect(screen.getByText(INITIAL_CANDIDATE.id)).toBeTruthy();
    expect(screen.getByText(INITIAL_CANDIDATE.email)).toBeTruthy();
    expect((screen.getByLabelText('Full Name') as HTMLInputElement).value).toBe('Asha Verma');
    expect((screen.getByLabelText('Phone Number') as HTMLInputElement).value).toBe('+91 9876543210');
    expect((screen.getByLabelText('Date of Birth') as HTMLInputElement).value).toBe('2001-05-14');

    // Restricted fields have no editable inputs
    expect(screen.queryByLabelText(/Email/i)).toBeNull();
    expect(screen.queryByLabelText(/Password/i)).toBeNull();
  });

  it('updates allowed fields via PATCH /api/candidates/me and refreshes AuthContext', async () => {
    let currentCandidate = { ...INITIAL_CANDIDATE };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ candidate: currentCandidate }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/candidates/me') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        currentCandidate = {
          ...currentCandidate,
          ...body,
          dateOfBirth: `${body.dateOfBirth}T00:00:00.000Z`,
          updatedAt: '2026-12-05T16:30:00.000Z',
        };
        return Promise.resolve(
          new Response(
            JSON.stringify({
              message: 'Profile updated successfully',
              candidate: currentCandidate,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/profile']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Full Name')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('Full Name'), { target: { value: 'Asha Sharma' } });
    fireEvent.change(screen.getByLabelText('Phone Number'), {
      target: { value: '+91 9123456789' },
    });
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '2000-08-21' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save Profile Changes' }));

    await waitFor(() => {
      expect(screen.getByText('Profile Saved')).toBeTruthy();
      expect(screen.getByText('Asha Sharma')).toBeTruthy();
    });

    const patchCall = fetchSpy.mock.calls.find(
      ([u, opts]) => String(u).includes('/api/candidates/me') && opts?.method === 'PATCH'
    );
    expect(patchCall?.[1]?.credentials).toBe('include');
    expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
      fullName: 'Asha Sharma',
      phone: '+91 9123456789',
      dateOfBirth: '2000-08-21',
    });

    // Verified AuthContext refreshed via GET /api/auth/me after PATCH
    const meCalls = fetchSpy.mock.calls.filter(([u]) => String(u).includes('/api/auth/me'));
    expect(meCalls.length).toBeGreaterThanOrEqual(2);
  });

  it('displays backend validation errors and rejects invalid frontend inputs', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ candidate: INITIAL_CANDIDATE }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/candidates/me') && init?.method === 'PATCH') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: 'Validation failed',
              details: {
                dateOfBirth: ['Date of birth must be a valid past date (YYYY-MM-DD)'],
              },
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/profile']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Phone Number')).toBeTruthy();
    });

    // Frontend validation blocks invalid phone
    fireEvent.change(screen.getByLabelText('Phone Number'), { target: { value: '123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Profile Changes' }));
    expect(screen.getByText('Phone number must contain between 7 and 15 digits')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/candidates/me'),
      expect.any(Object)
    );

    // Fix phone, submit future date to trigger backend authoritative 400 error
    fireEvent.change(screen.getByLabelText('Phone Number'), {
      target: { value: '+91 9876543210' },
    });
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '2099-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Profile Changes' }));

    await waitFor(() => {
      expect(screen.getByText('Could Not Update Profile')).toBeTruthy();
      expect(
        screen.getByText('Date of birth must be a valid past date (YYYY-MM-DD)')
      ).toBeTruthy();
    });
  });
});
