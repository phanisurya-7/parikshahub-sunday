import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { fetchMyApplications } from '../api/applications';
import { ApiClientError } from '../api/client';
import {
  fetchMyPayments,
  initiatePayment,
  simulateDevPaymentOutcome,
} from '../api/payments';
import { Badge } from '../components/ui/Badge';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { CreditCardIcon } from '../components/ui/Icons';
import { Spinner } from '../components/ui/Spinner';
import { StatusBanner } from '../components/ui/StatusBanner';
import { ApplicationItem, PaymentItem, PaymentOutcome } from '../types/api';
import {
  formatApplicationStatus,
  getApplicationBadgeVariant,
  getPaymentBadgeVariant,
} from '../utils/statusBadges';

interface PaymentFeedback {
  variant: 'success' | 'warning' | 'error' | 'info';
  title: string;
  message: string;
  retryAction?: () => void;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pay_${crypto.randomUUID()}`;
  }
  return `pay_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function PaymentsPage() {
  const [searchParams] = useSearchParams();
  const highlightedAppId = searchParams.get('applicationId');

  const [payments, setPayments] = useState<PaymentItem[]>([]);
  const [applications, setApplications] = useState<ApplicationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const inFlightRef = useRef<boolean>(false);
  const [initiatingAppId, setInitiatingAppId] = useState<string | null>(null);
  const [simulatingKey, setSimulatingKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<PaymentFeedback | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);

    const [paymentsResult, appsResult] = await Promise.allSettled([
      fetchMyPayments(),
      fetchMyApplications(),
    ]);

    const errors: string[] = [];

    if (paymentsResult.status === 'fulfilled') {
      setPayments(paymentsResult.value.payments);
    } else {
      setPayments([]);
      errors.push(
        paymentsResult.reason instanceof Error
          ? paymentsResult.reason.message
          : 'Unable to load payment history.'
      );
    }

    if (appsResult.status === 'fulfilled') {
      setApplications(appsResult.value.applications);
    } else {
      setApplications([]);
      errors.push(
        appsResult.reason instanceof Error
          ? appsResult.reason.message
          : 'Unable to load applications.'
      );
    }

    if (errors.length > 0) {
      setLoadError(errors.join(' '));
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeOrPaidAppIds = useMemo(() => {
    const ids = new Set<string>();
    for (const payment of payments) {
      if (
        payment.status === 'PENDING' ||
        payment.status === 'PROCESSING' ||
        payment.status === 'SUCCESS'
      ) {
        ids.add(payment.applicationId);
      }
    }
    return ids;
  }, [payments]);

  const payableApplications = useMemo(() => {
    const list = applications.filter(
      (app) =>
        (app.status === 'DRAFT' || app.status === 'SUBMITTED') &&
        !activeOrPaidAppIds.has(app.id)
    );

    if (highlightedAppId) {
      return [...list].sort((a, b) =>
        a.id === highlightedAppId ? -1 : b.id === highlightedAppId ? 1 : 0
      );
    }
    return list;
  }, [applications, activeOrPaidAppIds, highlightedAppId]);

  const handleInitiatePayment = useCallback(
    async (applicationId: string, existingKey?: string) => {
      if (inFlightRef.current) {
        return;
      }

      const idempotencyKey = existingKey ?? generateIdempotencyKey();
      inFlightRef.current = true;
      setInitiatingAppId(applicationId);
      setFeedback(null);

      try {
        // Send ONLY applicationId and idempotencyKey; backend derives amount and candidateId
        const response = await initiatePayment({
          applicationId,
          idempotencyKey,
        });

        setFeedback({
          variant: 'info',
          title: response.message,
          message: `Payment ${response.payment.id} is ${response.payment.status} for ₹${response.payment.amount} (Application ${response.payment.application.applicationNumber}).`,
        });

        await loadData();
      } catch (err) {
        if (err instanceof ApiClientError) {
          const retryable = err.status === 0 || err.status >= 500;
          setFeedback({
            variant: err.status === 409 ? 'warning' : 'error',
            title: err.status === 409 ? 'Payment Already Exists' : 'Payment Initiation Failed',
            message: err.message,
            retryAction: retryable
              ? () => void handleInitiatePayment(applicationId, idempotencyKey)
              : undefined,
          });
        } else {
          setFeedback({
            variant: 'error',
            title: 'Network Error',
            message: 'Unable to initiate payment. You can safely retry with the same key.',
            retryAction: () => void handleInitiatePayment(applicationId, idempotencyKey),
          });
        }
      } finally {
        inFlightRef.current = false;
        setInitiatingAppId(null);
      }
    },
    [loadData]
  );

  const handleSimulateOutcome = useCallback(
    async (paymentId: string, outcome: PaymentOutcome) => {
      if (inFlightRef.current) {
        return;
      }

      inFlightRef.current = true;
      setSimulatingKey(`${paymentId}:${outcome}`);
      setFeedback(null);

      try {
        const result = await simulateDevPaymentOutcome({ paymentId, outcome });
        const updatedStatus = result.payment.status;

        const variant =
          updatedStatus === 'SUCCESS'
            ? 'success'
            : updatedStatus === 'FAILED'
              ? 'error'
              : 'warning';

        setFeedback({
          variant,
          title: result.ignored
            ? 'Out-of-Order Callback Ignored'
            : result.idempotent
              ? 'Idempotent Callback Result'
              : `Simulated Outcome: ${outcome}`,
          message: `${result.message} (Payment: ${updatedStatus}, Application: ${formatApplicationStatus(
            result.payment.application.status
          )}).`,
        });

        await loadData();
      } catch (err) {
        if (err instanceof ApiClientError) {
          const retryable = err.status === 0 || err.status >= 500;
          setFeedback({
            variant: err.status === 409 ? 'warning' : 'error',
            title: 'Simulator Error',
            message: err.message,
            retryAction: retryable
              ? () => void handleSimulateOutcome(paymentId, outcome)
              : undefined,
          });
        } else {
          setFeedback({
            variant: 'error',
            title: 'Network Error',
            message: 'Unable to reach the local simulator endpoint.',
            retryAction: () => void handleSimulateOutcome(paymentId, outcome),
          });
        }
      } finally {
        inFlightRef.current = false;
        setSimulatingKey(null);
      }
    },
    [loadData]
  );

  const isBusy = initiatingAppId !== null || simulatingKey !== null;

  return (
    <div className="dashboard-stack">
      <StatusBanner
        variant="info"
        title="Local Payment Simulator (Development Only)"
        message="This portal uses a local simulated payment flow for assessment and testing. No real bank, card, or external gateway is connected."
      />

      {feedback && (
        <div className="feedback-wrap">
          <StatusBanner variant={feedback.variant} title={feedback.title} message={feedback.message} />
          {feedback.retryAction && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={feedback.retryAction}
              disabled={isBusy}
            >
              Retry Request
            </button>
          )}
        </div>
      )}

      {loading ? (
        <Card>
          <Spinner label="Loading payment history and eligible applications..." />
        </Card>
      ) : loadError ? (
        <Card title="Fee Payments">
          <StatusBanner variant="error" title="Unable to Load Payments" message={loadError} />
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void loadData()}>
            Retry
          </button>
        </Card>
      ) : (
        <>
          {/* Section 1: Eligible Applications for Payment Initiation */}
          <Card
            title="Applications Pending Payment"
            subtitle="Initiate fee payment for eligible applications (fee is verified from the Exam record)"
            headerAction={
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => void loadData()}
                disabled={loading || isBusy}
              >
                Refresh
              </button>
            }
          >
            {payableApplications.length === 0 ? (
              <EmptyState
                title="No Applications Awaiting Initiation"
                description="All your eligible applications either have an active/confirmed payment or you have not applied to an exam yet."
                action={
                  <Link to="/exams" className="btn btn-secondary btn-sm">
                    Browse Open Examinations
                  </Link>
                }
              />
            ) : (
              <div className="applications-list">
                {payableApplications.map((app) => {
                  const isInitiatingThis = initiatingAppId === app.id;
                  const isHighlighted = highlightedAppId === app.id;

                  return (
                    <article
                      key={app.id}
                      className={`application-row-card ${isHighlighted ? 'is-highlighted' : ''}`}
                    >
                      <div className="application-row-main">
                        <div className="exam-preview-top">
                          <span className="exam-code-tag">{app.applicationNumber}</span>
                          <Badge variant={getApplicationBadgeVariant(app.status)}>
                            {formatApplicationStatus(app.status)}
                          </Badge>
                        </div>
                        <h3 className="exam-card-title">{app.exam.title}</h3>
                        <p className="dashboard-item-meta">
                          Exam Code: <strong>{app.exam.examCode}</strong>
                        </p>
                      </div>

                      <div className="application-row-side">
                        <div className="application-fee-box">
                          <span className="fee-label">Amount Payable</span>
                          <strong className="fee-value">₹{app.exam.applicationFee}</strong>
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={isBusy}
                          onClick={() => void handleInitiatePayment(app.id)}
                        >
                          {isInitiatingThis ? 'Initiating...' : 'Pay Now'}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Section 2: Payment History & Local Development Simulator */}
          <Card
            title="Payment History &amp; Simulator"
            subtitle="Track payment status, transitions, and simulate local gateway callbacks"
          >
            {payments.length === 0 ? (
              <EmptyState
                title="No Payment Records Yet"
                description="Once you click Pay Now on an eligible application, your payment attempt and status transitions will appear here."
                icon={<CreditCardIcon className="icon-md" />}
              />
            ) : (
              <div className="payments-list">
                {payments.map((payment) => {
                  const canSimulate =
                    payment.status === 'PENDING' || payment.status === 'PROCESSING';

                  return (
                    <article key={payment.id} className="payment-card">
                      <div className="payment-card-top">
                        <div>
                          <div className="exam-preview-top">
                            <span className="exam-code-tag">
                              {payment.application.applicationNumber}
                            </span>
                            <Badge variant={getPaymentBadgeVariant(payment.status)}>
                              {payment.status}
                            </Badge>
                            <Badge variant={getApplicationBadgeVariant(payment.application.status)}>
                              App: {formatApplicationStatus(payment.application.status)}
                            </Badge>
                          </div>
                          <h3 className="exam-card-title">{payment.application.exam.title}</h3>
                          <p className="dashboard-item-meta">
                            Created {new Date(payment.createdAt).toLocaleString()} · Idempotency Key:{' '}
                            <code>{payment.idempotencyKey}</code>
                          </p>
                        </div>

                        <div className="application-fee-box">
                          <span className="fee-label">Amount</span>
                          <strong className="fee-value">₹{payment.amount}</strong>
                        </div>
                      </div>

                      {payment.status === 'SUCCESS' && (
                        <StatusBanner
                          variant="success"
                          title="Payment Confirmed"
                          message={`Gateway Transaction ID: ${payment.gatewayTransactionId ?? 'Recorded'}. Your application is now CONFIRMED.`}
                        />
                      )}

                      {payment.status === 'PROCESSING' && (
                        <StatusBanner
                          variant="warning"
                          title="Outcome Uncertain (Processing / Timeout)"
                          message="The gateway timed out or is still processing. Final payment confirmation is not yet known—do not assume failure."
                        />
                      )}

                      {payment.status === 'FAILED' && (
                        <StatusBanner
                          variant="error"
                          title="Payment Failed"
                          message="This payment attempt failed. You can safely initiate a new payment attempt from Applications Pending Payment above."
                        />
                      )}

                      {payment.statusNote && (
                        <p className="payment-note">
                          <strong>Latest Note:</strong> {payment.statusNote}
                        </p>
                      )}

                      {payment.transitions.length > 0 && (
                        <div className="transitions-box">
                          <h4 className="transitions-title">Status Transition History</h4>
                          <ul className="transitions-list">
                            {payment.transitions.map((tr) => (
                              <li key={tr.id} className="transition-item">
                                <span className="transition-event">{tr.eventType}</span>
                                <span className="transition-flow">
                                  {tr.fromStatus ?? 'NEW'} → {tr.toStatus}
                                </span>
                                <span className="transition-time">
                                  {new Date(tr.createdAt).toLocaleTimeString()}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {canSimulate && (
                        <div className="simulator-panel">
                          <div className="simulator-header">
                            <Badge variant="warning">Development-Only Simulator</Badge>
                            <span>
                              Simulate a signed local callback for payment{' '}
                              <code>{payment.id.slice(0, 8)}</code>:
                            </span>
                          </div>
                          <div className="simulator-actions">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={isBusy}
                              onClick={() => void handleSimulateOutcome(payment.id, 'SUCCESS')}
                            >
                              {simulatingKey === `${payment.id}:SUCCESS`
                                ? 'Simulating...'
                                : 'Simulate SUCCESS'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              disabled={isBusy}
                              onClick={() => void handleSimulateOutcome(payment.id, 'TIMEOUT')}
                            >
                              {simulatingKey === `${payment.id}:TIMEOUT`
                                ? 'Simulating...'
                                : 'Simulate TIMEOUT'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger-outline btn-sm"
                              disabled={isBusy}
                              onClick={() => void handleSimulateOutcome(payment.id, 'FAILED')}
                            >
                              {simulatingKey === `${payment.id}:FAILED`
                                ? 'Simulating...'
                                : 'Simulate FAILED'}
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
