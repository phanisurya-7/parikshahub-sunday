import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import App from '../App';

function fillRegistrationForm(overrides?: Partial<Record<string, string>>) {
  const values = {
    fullName: 'Asha Verma',
    email: 'Asha.Verma@Example.com',
    phone: '+91 9876543210',
    dateOfBirth: '2001-05-14',
    password: 'StrongPassword123',
    confirmPassword: 'StrongPassword123',
    ...overrides,
  };

  fireEvent.change(screen.getByLabelText('Full Name'), { target: { value: values.fullName } });
  fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: values.email } });
  fireEvent.change(screen.getByLabelText('Phone Number'), { target: { value: values.phone } });
  fireEvent.change(screen.getByLabelText('Date of Birth'), {
    target: { value: values.dateOfBirth },
  });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: values.password } });
  fireEvent.change(screen.getByLabelText('Confirm Password'), {
    target: { value: values.confirmPassword },
  });
}

describe('RegisterPage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('submits candidate registration with credentials: include and shows confirmation with login link', async () => {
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
      if (url.includes('/api/auth/register')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              message: 'Candidate registered successfully',
              candidate: {
                id: '11111111-1111-4111-8111-111111111111',
                fullName: 'Asha Verma',
                email: 'asha.verma@example.com',
                phone: '+91 9876543210',
                dateOfBirth: '2001-05-14T00:00:00.000Z',
                createdAt: '2026-12-05T15:00:00.000Z',
                updatedAt: '2026-12-05T15:00:00.000Z',
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/register']}>
        <App />
      </MemoryRouter>
    );

    expect(
      screen.getByRole('link', { name: 'Sign in to your account' }).getAttribute('href')
    ).toBe('/login');

    fillRegistrationForm();
    fireEvent.click(screen.getByRole('button', { name: 'Create Candidate Account' }));

    await waitFor(() => {
      expect(screen.getByText('Registration Successful')).toBeTruthy();
    });

    expect(screen.getByText('asha.verma@example.com')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Proceed to Login' }).getAttribute('href')).toBe(
      '/login'
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/register'),
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
      })
    );
  });

  it('shows client-side validation errors without calling register endpoint when input is invalid', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(
      <MemoryRouter initialEntries={['/register']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/auth/me'),
        expect.any(Object)
      );
    });

    fillRegistrationForm({
      email: 'bad-email',
      password: 'short',
      confirmPassword: 'different',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Candidate Account' }));

    expect(screen.getByText('Please enter a valid email address')).toBeTruthy();
    expect(screen.getByText('Password must be at least 8 characters')).toBeTruthy();
    expect(screen.getByText('Passwords do not match')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/register'),
      expect.any(Object)
    );
  });

  it('displays backend 409 duplicate email error cleanly', async () => {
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
            error: 'A candidate with this email already exists',
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } }
        )
      );
    });

    render(
      <MemoryRouter initialEntries={['/register']}>
        <App />
      </MemoryRouter>
    );

    fillRegistrationForm();
    fireEvent.click(screen.getByRole('button', { name: 'Create Candidate Account' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        'A candidate with this email already exists'
      );
    });
  });
});
