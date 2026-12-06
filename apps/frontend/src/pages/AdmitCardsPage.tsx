import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  downloadAdmitCardPdf,
  fetchAdmitCardMeta,
  triggerBlobDownload,
} from '../api/admitCards';
import { fetchMyApplications } from '../api/applications';
import { ApiClientError } from '../api/client';
import { Badge } from '../components/ui/Badge';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { IdCardIcon } from '../components/ui/Icons';
import { Spinner } from '../components/ui/Spinner';
import { StatusBanner } from '../components/ui/StatusBanner';
import { AdmitCardMeta, ApplicationItem } from '../types/api';

type AdmitCardEntryState =
  | { kind: 'issued'; admitCard: AdmitCardMeta }
  | { kind: 'revoked'; admitCard: AdmitCardMeta }
  | { kind: 'pending' }
  | { kind: 'error'; message: string };

interface CandidateAdmitCardEntry {
  application: ApplicationItem;
  state: AdmitCardEntryState;
}

function getEntryBadge(state: AdmitCardEntryState) {
  switch (state.kind) {
    case 'issued':
      return <Badge variant="success">ISSUED</Badge>;
    case 'revoked':
      return <Badge variant="danger">REVOKED</Badge>;
    case 'pending':
      return <Badge variant="warning">NOT ISSUED</Badge>;
    case 'error':
      return <Badge variant="danger">ERROR</Badge>;
  }
}

export function AdmitCardsPage() {
  const [entries, setEntries] = useState<CandidateAdmitCardEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadErrors, setDownloadErrors] = useState<Record<string, string>>({});

  const loadAdmitCards = useCallback(async () => {
    setLoading(true);
    setError(null);
    setDownloadErrors({});

    try {
      const { applications } = await fetchMyApplications();
      const confirmedApplications = applications.filter((app) => app.status === 'CONFIRMED');

      const resolvedEntries = await Promise.all(
        confirmedApplications.map(async (application): Promise<CandidateAdmitCardEntry> => {
          try {
            const { admitCard } = await fetchAdmitCardMeta(application.id);
            if (admitCard.status === 'ISSUED') {
              return { application, state: { kind: 'issued', admitCard } };
            }
            return { application, state: { kind: 'revoked', admitCard } };
          } catch (err) {
            if (err instanceof ApiClientError && err.status === 404) {
              return { application, state: { kind: 'pending' } };
            }
            const message =
              err instanceof Error ? err.message : 'Unable to check admit card status.';
            return { application, state: { kind: 'error', message } };
          }
        })
      );

      setEntries(resolvedEntries);
    } catch (err) {
      setEntries([]);
      setError(err instanceof Error ? err.message : 'Unable to load admit cards.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdmitCards();
  }, [loadAdmitCards]);

  const handleDownloadPdf = async (applicationId: string) => {
    setDownloadingId(applicationId);
    setDownloadErrors((prev) => {
      const next = { ...prev };
      delete next[applicationId];
      return next;
    });

    try {
      const { blob, filename } = await downloadAdmitCardPdf(applicationId);
      triggerBlobDownload(blob, filename);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to download admit card PDF.';
      setDownloadErrors((prev) => ({ ...prev, [applicationId]: message }));
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div className="dashboard-stack">
      <Card
        title="Admit Cards"
        subtitle="View hall ticket details and download verified PDFs for confirmed applications"
        headerAction={
          <div className="card-header-actions">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => void loadAdmitCards()}
              disabled={loading}
            >
              {loading ? 'Refreshing...' : 'Refresh'}
            </button>
            <Link to="/applications" className="btn btn-secondary btn-sm">
              My Applications
            </Link>
          </div>
        }
      >
        {loading ? (
          <Spinner label="Loading your admit cards..." />
        ) : error ? (
          <div className="error-retry-wrap">
            <StatusBanner variant="error" title="Unable to Load Admit Cards" message={error} />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void loadAdmitCards()}
            >
              Retry
            </button>
          </div>
        ) : entries.length === 0 ? (
          <EmptyState
            title="No Confirmed Applications Found"
            description="Admit cards are checked for confirmed applications. Complete fee payment or apply to an open examination first."
            icon={<IdCardIcon className="icon-md" />}
            action={
              <Link to="/applications" className="btn btn-primary btn-sm">
                View My Applications
              </Link>
            }
          />
        ) : (
          <div className="payments-list">
            {entries.map(({ application, state }) => {
              const cardDownloadError = downloadErrors[application.id];
              const isDownloading = downloadingId === application.id;
              const hasMeta = state.kind === 'issued' || state.kind === 'revoked';

              return (
                <article key={application.id} className="payment-card">
                  <div className="payment-card-top">
                    <div className="application-row-main">
                      <div className="exam-preview-top">
                        <span className="exam-code-tag">{application.applicationNumber}</span>
                        <Badge variant="success">CONFIRMED</Badge>
                        {getEntryBadge(state)}
                      </div>
                      <h3 className="exam-card-title">{application.exam.title}</h3>
                      <p className="dashboard-item-meta">
                        Exam Code: <strong>{application.exam.examCode}</strong>
                      </p>
                    </div>

                    <div className="application-row-side">
                      {state.kind === 'issued' && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void handleDownloadPdf(application.id)}
                          disabled={isDownloading}
                        >
                          {isDownloading ? 'Downloading...' : 'Download PDF'}
                        </button>
                      )}
                      <Link to={`/exams/${application.examId}`} className="btn btn-outline btn-sm">
                        View Examination
                      </Link>
                    </div>
                  </div>

                  {state.kind === 'pending' && (
                    <p className="payment-note">Admit card not yet issued</p>
                  )}

                  {state.kind === 'revoked' && (
                    <StatusBanner
                      variant="warning"
                      title="Admit Card Revoked"
                      message="This admit card has been revoked and is not available for download."
                    />
                  )}

                  {state.kind === 'error' && (
                    <StatusBanner
                      variant="error"
                      title="Unable to Retrieve Admit Card"
                      message={state.message}
                    />
                  )}

                  {cardDownloadError && (
                    <StatusBanner
                      variant="error"
                      title="PDF Download Failed"
                      message={cardDownloadError}
                    />
                  )}

                  {hasMeta && (
                    <div className="transitions-box">
                      <h4 className="transitions-title">Admit Card Details</h4>
                      <dl className="admit-card-meta-grid">
                        <div className="admit-card-meta-item">
                          <dt>Roll Number</dt>
                          <dd>{state.admitCard.rollNumber}</dd>
                        </div>
                        <div className="admit-card-meta-item">
                          <dt>Seat Number</dt>
                          <dd>{state.admitCard.seatNumber}</dd>
                        </div>
                        <div className="admit-card-meta-item">
                          <dt>Exam Centre</dt>
                          <dd>
                            {state.admitCard.centre.name} ({state.admitCard.centre.centreCode})
                            {state.admitCard.centre.district
                              ? `, ${state.admitCard.centre.district}`
                              : ''}
                          </dd>
                        </div>
                        <div className="admit-card-meta-item">
                          <dt>Version</dt>
                          <dd>v{state.admitCard.version}</dd>
                        </div>
                        <div className="admit-card-meta-item">
                          <dt>Status</dt>
                          <dd>{state.admitCard.status}</dd>
                        </div>
                        <div className="admit-card-meta-item">
                          <dt>Issued Date</dt>
                          <dd>
                            {state.admitCard.issuedAt
                              ? new Date(state.admitCard.issuedAt).toLocaleString()
                              : '—'}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
