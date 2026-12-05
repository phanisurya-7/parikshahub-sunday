import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchMyApplications } from '../api/applications';
import { fetchOpenExams } from '../api/exams';
import { Badge } from '../components/ui/Badge';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { ClipboardCheckIcon } from '../components/ui/Icons';
import { Spinner } from '../components/ui/Spinner';
import { StatusBanner } from '../components/ui/StatusBanner';
import { useAuth } from '../context/AuthContext';
import { useExamApplicationSubmit } from '../hooks/useExamApplicationSubmit';
import { ApplicationItem, ExamItem } from '../types/api';
import {
  formatApplicationStatus,
  getApplicationBadgeVariant,
  getExamBadgeVariant,
  getExamWindowInfo,
} from '../utils/statusBadges';

export function ExamsPage() {
  const { isAuthenticated } = useAuth();

  const [exams, setExams] = useState<ExamItem[]>([]);
  const [applications, setApplications] = useState<ApplicationItem[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const refreshApplications = useCallback(async () => {
    if (!isAuthenticated) {
      setApplications([]);
      return;
    }
    try {
      const response = await fetchMyApplications();
      setApplications(response.applications);
    } catch {
      // Keep existing application state if background refresh fails
    }
  }, [isAuthenticated]);

  const loadExams = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const [examsResponse, appsResponse] = await Promise.all([
        fetchOpenExams(),
        isAuthenticated ? fetchMyApplications().catch(() => null) : Promise.resolve(null),
      ]);

      // Display only OPEN examinations in the available examinations list
      setExams(examsResponse.exams.filter((exam) => exam.status === 'OPEN'));
      if (appsResponse) {
        setApplications(appsResponse.applications);
      }
    } catch (err) {
      setExams([]);
      setError(err instanceof Error ? err.message : 'Unable to load open examinations.');
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    void loadExams();
  }, [loadExams]);

  const { submittingExamId, feedback, apply } = useExamApplicationSubmit(refreshApplications);

  const applicationByExamId = useMemo(() => {
    const map = new Map<string, ApplicationItem>();
    for (const app of applications) {
      map.set(app.examId, app);
    }
    return map;
  }, [applications]);

  const filteredExams = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return exams;
    }
    return exams.filter(
      (exam) =>
        exam.title.toLowerCase().includes(q) || exam.examCode.toLowerCase().includes(q)
    );
  }, [exams, searchQuery]);

  return (
    <div className="dashboard-stack">
      <Card
        title="Available Examinations"
        subtitle="Browse active OPEN examinations and apply online"
        headerAction={
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => void loadExams()}
            disabled={loading}
          >
            {loading ? 'Refreshing...' : 'Refresh List'}
          </button>
        }
      >
        <div className="exam-toolbar">
          <div className="exam-search-wrap">
            <label htmlFor="exam-search" className="sr-only">
              Search examinations by title or code
            </label>
            <input
              id="exam-search"
              type="search"
              placeholder="Search by examination title or code..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          {!loading && !error && (
            <span className="exam-count-label">
              Showing {filteredExams.length} of {exams.length} open examination
              {exams.length === 1 ? '' : 's'}
            </span>
          )}
        </div>

        {feedback && (
          <div className="feedback-wrap">
            <StatusBanner variant={feedback.type} title={feedback.title} message={feedback.message} />
            {feedback.retryable && (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => void apply(feedback.examId)}
                disabled={submittingExamId !== null}
              >
                Retry Submission
              </button>
            )}
          </div>
        )}

        {loading ? (
          <Spinner label="Loading available examinations..." />
        ) : error ? (
          <div className="error-retry-wrap">
            <StatusBanner variant="error" title="Unable to Load Examinations" message={error} />
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void loadExams()}>
              Retry
            </button>
          </div>
        ) : exams.length === 0 ? (
          <EmptyState
            title="No Open Examinations Available"
            description="There are currently no OPEN examinations accepting applications. Please check back later."
            icon={<ClipboardCheckIcon className="icon-md" />}
          />
        ) : filteredExams.length === 0 ? (
          <EmptyState
            title="No Matching Examinations"
            description={`No open examinations match "${searchQuery.trim()}".`}
            action={
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSearchQuery('')}
              >
                Clear Search
              </button>
            }
          />
        ) : (
          <div className="exams-grid">
            {filteredExams.map((exam) => {
              const windowInfo = getExamWindowInfo(exam);
              const existingApp = applicationByExamId.get(exam.id);
              const isSubmittingThis = submittingExamId === exam.id;

              return (
                <article key={exam.id} className="exam-card">
                  <div className="exam-card-header">
                    <span className="exam-code-tag">{exam.examCode}</span>
                    <div className="exam-badges">
                      <Badge variant={getExamBadgeVariant(exam.status)}>{exam.status}</Badge>
                      <Badge variant={windowInfo.isOpen ? 'info' : 'danger'}>
                        {windowInfo.label}
                      </Badge>
                    </div>
                  </div>

                  <h3 className="exam-card-title">{exam.title}</h3>
                  <p className="exam-card-desc">
                    {exam.description ?? 'Official examination notification and online application.'}
                  </p>

                  <dl className="exam-meta-grid">
                    <div>
                      <dt>Application Fee</dt>
                      <dd>₹{exam.applicationFee}</dd>
                    </div>
                    <div>
                      <dt>Start Date</dt>
                      <dd>{new Date(exam.applicationStartDate).toLocaleDateString()}</dd>
                    </div>
                    <div>
                      <dt>End Date</dt>
                      <dd>{new Date(exam.applicationEndDate).toLocaleDateString()}</dd>
                    </div>
                  </dl>

                  {existingApp && (
                    <div className="applied-notice">
                      <span>
                        Applied: <strong>{existingApp.applicationNumber}</strong>
                      </span>
                      <Badge variant={getApplicationBadgeVariant(existingApp.status)}>
                        {formatApplicationStatus(existingApp.status)}
                      </Badge>
                    </div>
                  )}

                  <div className="exam-card-actions">
                    <Link to={`/exams/${exam.id}`} className="btn btn-outline btn-sm">
                      View Details
                    </Link>

                    {!isAuthenticated ? (
                      <Link to="/login" className="btn btn-primary btn-sm">
                        Sign in to Apply
                      </Link>
                    ) : existingApp ? (
                      <button type="button" className="btn btn-secondary btn-sm" disabled>
                        Already Applied
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={!windowInfo.isOpen || submittingExamId !== null}
                        onClick={() => void apply(exam.id)}
                      >
                        {isSubmittingThis ? 'Applying...' : 'Apply Now'}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
