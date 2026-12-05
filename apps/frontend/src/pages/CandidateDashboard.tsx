import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchMyApplications } from '../api/applications';
import { fetchOpenExams } from '../api/exams';
import { Badge } from '../components/ui/Badge';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import {
  ClipboardCheckIcon,
  CreditCardIcon,
  DocumentIcon,
  UserIcon,
} from '../components/ui/Icons';
import { Spinner } from '../components/ui/Spinner';
import { StatusBanner } from '../components/ui/StatusBanner';
import { useAuth } from '../context/AuthContext';
import { ApplicationItem, ExamItem } from '../types/api';
import {
  formatApplicationStatus,
  getApplicationBadgeVariant,
  getExamBadgeVariant,
} from '../utils/statusBadges';

const PENDING_STATUSES = new Set(['DRAFT', 'SUBMITTED', 'PAYMENT_PENDING']);

const QUICK_LINKS = [
  {
    to: '/exams',
    title: 'Available Examinations',
    description: 'Browse currently open exams, dates, and fee schedules.',
    icon: ClipboardCheckIcon,
  },
  {
    to: '/applications',
    title: 'My Applications',
    description: 'Review your application numbers and submission progress.',
    icon: DocumentIcon,
  },
  {
    to: '/payments',
    title: 'Fee Payments',
    description: 'View payment status and complete pending examination fees.',
    icon: CreditCardIcon,
  },
  {
    to: '/profile',
    title: 'My Profile',
    description: 'View or update your candidate contact details and date of birth.',
    icon: UserIcon,
  },
];

export function CandidateDashboard() {
  const { candidate } = useAuth();

  const [exams, setExams] = useState<ExamItem[]>([]);
  const [applications, setApplications] = useState<ApplicationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [examsError, setExamsError] = useState<string | null>(null);
  const [applicationsError, setApplicationsError] = useState<string | null>(null);

  const loadDashboardData = useCallback(async () => {
    setLoading(true);
    setExamsError(null);
    setApplicationsError(null);

    const [examsResult, applicationsResult] = await Promise.allSettled([
      fetchOpenExams(),
      fetchMyApplications(),
    ]);

    if (examsResult.status === 'fulfilled') {
      setExams(examsResult.value.exams);
    } else {
      setExams([]);
      setExamsError(
        examsResult.reason instanceof Error
          ? examsResult.reason.message
          : 'Unable to load available examinations.'
      );
    }

    if (applicationsResult.status === 'fulfilled') {
      setApplications(applicationsResult.value.applications);
    } else {
      setApplications([]);
      setApplicationsError(
        applicationsResult.reason instanceof Error
          ? applicationsResult.reason.message
          : 'Unable to load your applications.'
      );
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    void loadDashboardData();
  }, [loadDashboardData]);

  const stats = useMemo(() => {
    const total = applications.length;
    const confirmed = applications.filter((app) => app.status === 'CONFIRMED').length;
    const pending = applications.filter((app) => PENDING_STATUSES.has(app.status)).length;
    return {
      total,
      confirmed,
      pending,
      openExams: exams.length,
    };
  }, [applications, exams]);

  const combinedError = [examsError, applicationsError].filter(Boolean).join(' ');

  return (
    <div className="dashboard-stack">
      {/* Welcome Header Banner */}
      <section className="dashboard-welcome-card">
        <div>
          <span className="hero-tag">Candidate Workspace</span>
          <h2>Welcome, {candidate?.fullName ?? 'Candidate'}</h2>
          <p className="dashboard-welcome-meta">
            {candidate?.email ? `Signed in as ${candidate.email}` : 'Authenticated session active'}
          </p>
        </div>

        <div className="dashboard-welcome-actions">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => void loadDashboardData()}
            disabled={loading}
          >
            {loading ? 'Refreshing...' : 'Refresh Data'}
          </button>
          <Link to="/exams" className="btn btn-primary btn-sm">
            Browse Examinations
          </Link>
        </div>
      </section>

      {combinedError && (
        <StatusBanner
          variant="error"
          title="Could Not Load All Dashboard Data"
          message={combinedError}
        />
      )}

      {loading ? (
        <Card>
          <Spinner label="Loading your dashboard summary..." />
        </Card>
      ) : (
        <>
          {/* Real API Statistics */}
          <section aria-label="Application Statistics" className="kpi-grid">
            <article className="kpi-card">
              <span className="kpi-label">Total Applications</span>
              <strong className="kpi-value">{applicationsError ? '—' : stats.total}</strong>
              <span className="kpi-sub">All recorded applications</span>
            </article>

            <article className="kpi-card kpi-card-success">
              <span className="kpi-label">Confirmed Applications</span>
              <strong className="kpi-value">{applicationsError ? '—' : stats.confirmed}</strong>
              <span className="kpi-sub">Verified &amp; confirmed</span>
            </article>

            <article className="kpi-card kpi-card-warning">
              <span className="kpi-label">Pending Applications</span>
              <strong className="kpi-value">{applicationsError ? '—' : stats.pending}</strong>
              <span className="kpi-sub">Draft, submitted, or payment pending</span>
            </article>

            <article className="kpi-card kpi-card-info">
              <span className="kpi-label">Available Examinations</span>
              <strong className="kpi-value">{examsError ? '—' : stats.openExams}</strong>
              <span className="kpi-sub">Currently accepting applications</span>
            </article>
          </section>

          {/* Main Dashboard Data Grid */}
          <section className="dashboard-two-col">
            <Card
              title="Recent Applications"
              subtitle="Your latest examination applications"
              headerAction={
                <Link to="/applications" className="btn btn-outline btn-sm">
                  View All
                </Link>
              }
            >
              {applicationsError ? (
                <StatusBanner
                  variant="error"
                  title="Applications Unavailable"
                  message={applicationsError}
                />
              ) : applications.length === 0 ? (
                <EmptyState
                  title="No Applications Yet"
                  description="You have not applied to any examinations yet. Check open examinations to get started."
                  icon={<DocumentIcon className="icon-md" />}
                />
              ) : (
                <ul className="dashboard-list">
                  {applications.slice(0, 5).map((app) => (
                    <li key={app.id} className="dashboard-list-item">
                      <div>
                        <div className="exam-preview-top">
                          <span className="exam-code-tag">{app.applicationNumber}</span>
                          <Badge variant={getApplicationBadgeVariant(app.status)}>
                            {formatApplicationStatus(app.status)}
                          </Badge>
                        </div>
                        <h3 className="dashboard-item-title">{app.exam.title}</h3>
                        <p className="dashboard-item-meta">
                          Code: {app.exam.examCode} · Created{' '}
                          {new Date(app.createdAt).toLocaleDateString()}
                        </p>
                      </div>
                      <span className="fee-pill">₹{app.exam.applicationFee}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card
              title="Available Examinations"
              subtitle="Examinations currently open for applications"
              headerAction={
                <Link to="/exams" className="btn btn-outline btn-sm">
                  View All
                </Link>
              }
            >
              {examsError ? (
                <StatusBanner
                  variant="error"
                  title="Examinations Unavailable"
                  message={examsError}
                />
              ) : exams.length === 0 ? (
                <EmptyState
                  title="No Open Examinations"
                  description="There are no examinations currently accepting applications."
                  icon={<ClipboardCheckIcon className="icon-md" />}
                />
              ) : (
                <ul className="dashboard-list">
                  {exams.slice(0, 4).map((exam) => (
                    <li key={exam.id} className="dashboard-list-item">
                      <div>
                        <div className="exam-preview-top">
                          <span className="exam-code-tag">{exam.examCode}</span>
                          <Badge variant={getExamBadgeVariant(exam.status)}>{exam.status}</Badge>
                        </div>
                        <h3 className="dashboard-item-title">{exam.title}</h3>
                        <p className="dashboard-item-meta">
                          Window: {new Date(exam.applicationStartDate).toLocaleDateString()} –{' '}
                          {new Date(exam.applicationEndDate).toLocaleDateString()}
                        </p>
                      </div>
                      <span className="fee-pill">₹{exam.applicationFee}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </section>

          {/* Quick Navigation Cards */}
          <section className="steps-section">
            <div className="section-heading">
              <h2>Quick Navigation</h2>
              <p>Jump directly to candidate portal sections.</p>
            </div>

            <div className="steps-grid">
              {QUICK_LINKS.map((item) => {
                const Icon = item.icon;
                return (
                  <Link key={item.to} to={item.to} className="quick-nav-card">
                    <div className="trust-icon">
                      <Icon className="icon-md" />
                    </div>
                    <h3>{item.title}</h3>
                    <p>{item.description}</p>
                  </Link>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
