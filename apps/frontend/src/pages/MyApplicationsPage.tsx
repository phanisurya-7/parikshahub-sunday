import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchMyApplications } from '../api/applications';
import { Badge } from '../components/ui/Badge';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { DocumentIcon } from '../components/ui/Icons';
import { Spinner } from '../components/ui/Spinner';
import { StatusBanner } from '../components/ui/StatusBanner';
import { ApplicationItem, ApplicationStatus } from '../types/api';
import { formatApplicationStatus, getApplicationBadgeVariant } from '../utils/statusBadges';

const STATUS_OPTIONS: Array<{ value: 'ALL' | ApplicationStatus; label: string }> = [
  { value: 'ALL', label: 'All Statuses' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'SUBMITTED', label: 'Submitted' },
  { value: 'PAYMENT_PENDING', label: 'Payment Pending' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export function MyApplicationsPage() {
  const [applications, setApplications] = useState<ApplicationItem[]>([]);
  const [statusFilter, setStatusFilter] = useState<'ALL' | ApplicationStatus>('ALL');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadApplications = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const response = await fetchMyApplications();
      setApplications(response.applications);
    } catch (err) {
      setApplications([]);
      setError(err instanceof Error ? err.message : 'Unable to load your applications.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadApplications();
  }, [loadApplications]);

  const filteredApplications = useMemo(() => {
    if (statusFilter === 'ALL') {
      return applications;
    }
    return applications.filter((app) => app.status === statusFilter);
  }, [applications, statusFilter]);

  return (
    <div className="dashboard-stack">
      <Card
        title="My Applications"
        subtitle="Examination applications submitted under your candidate account"
        headerAction={
          <div className="card-header-actions">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => void loadApplications()}
              disabled={loading}
            >
              {loading ? 'Refreshing...' : 'Refresh'}
            </button>
            <Link to="/exams" className="btn btn-primary btn-sm">
              Browse Examinations
            </Link>
          </div>
        }
      >
        <div className="exam-toolbar">
          <div className="filter-group">
            <label htmlFor="application-status-filter">Filter by Status</label>
            <select
              id="application-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | ApplicationStatus)}
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {!loading && !error && (
            <span className="exam-count-label">
              Showing {filteredApplications.length} of {applications.length} application
              {applications.length === 1 ? '' : 's'}
            </span>
          )}
        </div>

        {loading ? (
          <Spinner label="Loading your applications..." />
        ) : error ? (
          <div className="error-retry-wrap">
            <StatusBanner variant="error" title="Unable to Load Applications" message={error} />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void loadApplications()}
            >
              Retry
            </button>
          </div>
        ) : applications.length === 0 ? (
          <EmptyState
            title="No Applications Found"
            description="You have not submitted any examination applications yet. Browse open examinations to apply."
            icon={<DocumentIcon className="icon-md" />}
            action={
              <Link to="/exams" className="btn btn-primary btn-sm">
                View Available Examinations
              </Link>
            }
          />
        ) : filteredApplications.length === 0 ? (
          <EmptyState
            title="No Applications Match Selected Status"
            description="Try clearing the status filter to view all your applications."
            action={
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setStatusFilter('ALL')}
              >
                Show All Applications
              </button>
            }
          />
        ) : (
          <div className="applications-list">
            {filteredApplications.map((app) => (
              <article key={app.id} className="application-row-card">
                <div className="application-row-main">
                  <div className="exam-preview-top">
                    <span className="exam-code-tag">{app.applicationNumber}</span>
                    <Badge variant={getApplicationBadgeVariant(app.status)}>
                      {formatApplicationStatus(app.status)}
                    </Badge>
                  </div>
                  <h3 className="exam-card-title">{app.exam.title}</h3>
                  <p className="dashboard-item-meta">
                    Exam Code: <strong>{app.exam.examCode}</strong> · Applied on{' '}
                    {new Date(app.createdAt).toLocaleDateString()}
                  </p>
                </div>

                <div className="application-row-side">
                  <div className="application-fee-box">
                    <span className="fee-label">Application Fee</span>
                    <strong className="fee-value">₹{app.exam.applicationFee}</strong>
                  </div>
                  {(app.status === 'DRAFT' ||
                    app.status === 'SUBMITTED' ||
                    app.status === 'PAYMENT_PENDING') && (
                    <Link
                      to={`/payments?applicationId=${app.id}`}
                      className="btn btn-primary btn-sm"
                    >
                      Pay Fee
                    </Link>
                  )}
                  <Link to={`/exams/${app.examId}`} className="btn btn-outline btn-sm">
                    View Examination
                  </Link>
                </div>
              </article>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
