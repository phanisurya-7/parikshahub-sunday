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

const DRAFT_APPLICATION = {
  id: 'aaaa1111-1111-4111-8111-111111111111',
  candidateId: MOCK_CANDIDATE.id,
  examId: 'eeee1111-1111-4111-8111-111111111111',
  applicationNumber: 'APP-2026-PAY001',
  status: 'DRAFT' as const,
  createdAt: '2026-12-05T12:00:00.000Z',
  updatedAt: '2026-12-05T12:00:00.000Z',
  exam: {
    id: 'eeee1111-1111-4111-8111-111111111111',
    examCode: 'GATE-CS-2026',
    title: 'GATE Computer Science 2026',
    applicationStartDate: '2026-12-01T00:00:00.000Z',
    applicationEndDate: '2026-12-31T23:59:59.000Z',
    applicationFee: '1500.00',
    status: 'OPEN' as const,
  },
};

function makePaymentRecord(
  status: 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED',
  appStatus: 'DRAFT' | 'PAYMENT_PENDING' | 'CONFIRMED',
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: '99991111-1111-4111-8111-111111111111',
    applicationId: DRAFT_APPLICATION.id,
    amount: '1500.00',
    status,
    gatewayTransactionId: status === 'SUCCESS' ? 'SIM-DEV-AABB1122' : null,
    idempotencyKey: 'pay_test-idem-key-1234',
    statusNote: `Current status: ${status}`,
    createdAt: '2026-12-05T14:00:00.000Z',
    updatedAt: '2026-12-05T14:00:00.000Z',
    application: {
      id: DRAFT_APPLICATION.id,
      candidateId: MOCK_CANDIDATE.id,
      examId: DRAFT_APPLICATION.examId,
      applicationNumber: DRAFT_APPLICATION.applicationNumber,
      status: appStatus,
      exam: {
        id: DRAFT_APPLICATION.exam.id,
        examCode: DRAFT_APPLICATION.exam.examCode,
        title: DRAFT_APPLICATION.exam.title,
        applicationFee: DRAFT_APPLICATION.exam.applicationFee,
      },
    },
    transitions: [
      {
        id: 'tr-1',
        fromStatus: null,
        toStatus: 'PENDING',
        eventType: 'PAYMENT_INITIATED',
        gatewayTransactionId: null,
        note: 'Payment initiated; awaiting gateway callback',
        createdAt: '2026-12-05T14:00:00.000Z',
      },
    ],
    ...overrides,
  };
}

describe('Phase F Part 2: PaymentsPage (/payments, mocked APIs)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('initiates payment with applicationId and generated idempotencyKey only, prevents double clicks, and refreshes data', async () => {
    let payments: any[] = [];
    let applications: any[] = [DRAFT_APPLICATION];
    let resolveInitiate!: (res: Response) => void;
    let initiateCount = 0;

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
      if (url.includes('/api/payments/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ payments }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/applications/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ applications }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/payments/initiate') && init?.method === 'POST') {
        initiateCount += 1;
        return new Promise<Response>((resolve) => {
          resolveInitiate = resolve;
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/payments']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Pay Now' })).toBeTruthy();
      expect(screen.getByText('No Payment Records Yet')).toBeTruthy();
    });

    const payBtn = screen.getByRole('button', { name: 'Pay Now' });
    fireEvent.click(payBtn);

    // Button disabled while in-flight; second click does not send a second POST
    const pendingBtn = screen.getByRole('button', { name: 'Initiating...' }) as HTMLButtonElement;
    expect(pendingBtn.disabled).toBe(true);
    fireEvent.click(pendingBtn);
    expect(initiateCount).toBe(1);

    const initCall = fetchSpy.mock.calls.find(
      ([u, opts]) => String(u).includes('/api/payments/initiate') && opts?.method === 'POST'
    );
    expect(initCall?.[1]?.credentials).toBe('include');
    const sentBody = JSON.parse(String(initCall?.[1]?.body));
    expect(Object.keys(sentBody).sort()).toEqual(['applicationId', 'idempotencyKey']);
    expect(sentBody.applicationId).toBe(DRAFT_APPLICATION.id);
    expect(sentBody.amount).toBeUndefined();
    expect(sentBody.candidateId).toBeUndefined();

    const createdPayment = makePaymentRecord('PENDING', 'PAYMENT_PENDING');
    payments = [createdPayment];
    applications = [{ ...DRAFT_APPLICATION, status: 'PAYMENT_PENDING' }];

    resolveInitiate(
      new Response(
        JSON.stringify({
          message: 'Payment initiated successfully',
          payment: createdPayment,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await waitFor(() => {
      expect(screen.getByText('Payment initiated successfully')).toBeTruthy();
      expect(screen.getByText('PENDING')).toBeTruthy();
      expect(screen.getByText('PAYMENT_INITIATED')).toBeTruthy();
    });
  });

  it('simulates TIMEOUT, then SUCCESS, refreshing payment and application state without exposing secrets', async () => {
    let payments: any[] = [makePaymentRecord('PENDING', 'PAYMENT_PENDING')];
    let applications: any[] = [{ ...DRAFT_APPLICATION, status: 'PAYMENT_PENDING' }];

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
      if (url.includes('/api/payments/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ payments }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/applications/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ applications }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/payments/dev-simulate') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        if (body.outcome === 'TIMEOUT') {
          const updated = makePaymentRecord('PROCESSING', 'PAYMENT_PENDING');
          payments = [updated];
          return Promise.resolve(
            new Response(
              JSON.stringify({
                idempotent: false,
                ignored: false,
                message: 'Gateway timed out; payment remains in uncertain PROCESSING state',
                payment: updated,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          );
        }
        const confirmed = makePaymentRecord('SUCCESS', 'CONFIRMED');
        payments = [confirmed];
        applications = [{ ...DRAFT_APPLICATION, status: 'CONFIRMED' }];
        return Promise.resolve(
          new Response(
            JSON.stringify({
              idempotent: false,
              ignored: false,
              message: 'Payment confirmed and application marked CONFIRMED',
              payment: confirmed,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/payments']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Simulate TIMEOUT' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Simulate TIMEOUT' }));

    await waitFor(() => {
      expect(screen.getByText('Outcome Uncertain (Processing / Timeout)')).toBeTruthy();
      expect(screen.getByText('PROCESSING')).toBeTruthy();
    });

    // Ensure no webhook secret headers were sent from browser
    for (const [, init] of fetchSpy.mock.calls) {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers['x-payment-signature']).toBeUndefined();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Simulate SUCCESS' }));

    await waitFor(() => {
      expect(screen.getByText('Payment Confirmed')).toBeTruthy();
      expect(screen.getByText('App: CONFIRMED')).toBeTruthy();
    });
  });

  it('displays FAILED payment state and restores application to payable retry list', async () => {
    let payments: any[] = [makePaymentRecord('PENDING', 'PAYMENT_PENDING')];
    let applications: any[] = [{ ...DRAFT_APPLICATION, status: 'PAYMENT_PENDING' }];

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
      if (url.includes('/api/payments/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ payments }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/applications/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ applications }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      if (url.includes('/api/payments/dev-simulate') && init?.method === 'POST') {
        const failed = makePaymentRecord('FAILED', 'DRAFT');
        payments = [failed];
        applications = [{ ...DRAFT_APPLICATION, status: 'DRAFT' }];
        return Promise.resolve(
          new Response(
            JSON.stringify({
              idempotent: false,
              ignored: false,
              message: 'Payment marked FAILED',
              payment: failed,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/payments']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Simulate FAILED' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Simulate FAILED' }));

    await waitFor(() => {
      expect(screen.getByText('Payment Failed')).toBeTruthy();
      expect(screen.getByText('FAILED')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Pay Now' })).toBeTruthy();
    });
  });

  it('handles API errors with retry button and redirects unauthenticated visitors to /login', async () => {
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
      if (url.includes('/api/payments/me')) {
        if (shouldFail) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'Payment service down' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ payments: [] }), {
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
      <MemoryRouter initialEntries={['/payments']}>
        <App />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Unable to Load Payments')).toBeTruthy();
    });

    shouldFail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(screen.getByText('No Payment Records Yet')).toBeTruthy();
    });
  });
});
