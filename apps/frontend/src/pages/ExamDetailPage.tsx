import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { fetchMyApplications } from '../api/applications';
import { fetchExamById } from '../api/exams';
import { Badge } from '../components/ui/Badge';
import { Card } from '../components/ui/Card';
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

export function ExamDetailPage() {
  const { examId } = useParams<{ examId: string }>();
  const { isAuthenticated } = useAuth();

  const [exam, setExam] = useState<ExamItem | null>(null);
  const [existingApp, setExistingApp] = useState<ApplicationItem | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const refreshMyApplication = useCallback(async () => {
    if (!isAuthenticated || !examId) {
      setExistingApp(null);
      return;
    }
    try {
      const response = await fetchMyApplications();
      const match = response.applications.find((app) => app.examId === examId) ?? null;
      setExistingApp(match);
    } catch {
      // Preserve current state if refresh fails
    }
  }, [examId, isAuthenticated]);

  const loadExamDetail = useCallback(async () => {
    if (!examId) {
      setError('Invalid examination ID.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const [examRes, appsRes] = await Promise.all([
        fetchExamById(examId),
        isAuthenticated ? fetchMyApplications().catch(() => null) : Promise.resolve(null),
      ]);

      setExam(examRes.exam);
      if (appsRes) {
        const match = appsRes.applications.find((app) => app.examId === examId) ?? null;
        setExistingApp(match);
      }
    } catch (err) {
      setExam(null);
      setError(err instanceof Error ? err.message : 'Unable to load examination details.');
    } finally {
      setLoading(false);
    }
  }, [examId, isAuthenticated]);

  useEffect(() => {
    void loadExamDetail();
  }, [loadExamDetail]);

  const { submittingExamId, feedback, apply } = useExamApplicationSubmit(refreshMyApplication);

  if (loading) {
    return (
      <Card>
        <Spinner label="Loading examination details..." />
      </Card>
    );
  }

  if (error || !exam) {
    return (
      <Card
        title="Examination Details"
        headerAction={
          <Link to="/exams" className="btn btn-outline btn-sm">
            Back to Examinations
          </Link>
        }
      >
        <StatusBanner
          variant="error"
          title="Could Not Load Examination"
          message={error ?? 'Examination not found.'}
        />
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void loadExamDetail()}>
          Retry
        </button>
      </Card>
    );
  }

  const windowInfo = getExamWindowInfo(exam);
  const isSubmitting = submittingExamId === exam.id;

  return (
    <div className="dashboard-stack">
      <Card
        title={exam.title}
        subtitle={`Examination Code: ${exam.examCode}`}
        headerAction={
          <Link to="/exams" className="btn btn-outline btn-sm">
            Back to Examinations
          </Link>
        }
      >
        <div className="detail-badges">
          <Badge variant={getExamBadgeVariant(exam.status)}>{exam.status}</Badge>
          <Badge variant={windowInfo.isOpen ? 'info' : 'danger'}>{windowInfo.label}</Badge>
        </div>

        <StatusBanner
          variant={windowInfo.isOpen ? 'info' : 'warning'}
          title={windowInfo.isOpen ? 'Application Window Active' : 'Applications Closed'}
          message={windowInfo.reason}
        />

        {feedback && (
          <div className="feedback-wrap">
            <StatusBanner variant={feedback.type} title={feedback.title} message={feedback.message} />
            {feedback.retryable && (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => void apply(exam.id)}
                disabled={isSubmitting}
              >
                Retry Submission
              </button>
            )}
          </div>
        )}

        <p className="detail-description">
          {exam.description ?? 'No additional description provided for this examination.'}
        </p>

        <dl className="summary-list">
          <div>
            <dt>Examination Code</dt>
            <dd>{exam.examCode}</dd>
          </div>
          <div>
            <dt>Application Fee</dt>
            <dd>₹{exam.applicationFee}</dd>
          </div>
          <div>
            <dt>Application Start Date</dt>
            <dd>{new Date(exam.applicationStartDate).toLocaleString()}</dd>
          </div>
          <div>
            <dt>Application End Date</dt>
            <dd>{new Date(exam.applicationEndDate).toLocaleString()}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>{exam.status}</dd>
          </div>
        </dl>

        {existingApp && (
          <div className="applied-notice">
            <span>
              Your Application Number: <strong>{existingApp.applicationNumber}</strong>
            </span>
            <Badge variant={getApplicationBadgeVariant(existingApp.status)}>
              {formatApplicationStatus(existingApp.status)}
            </Badge>
          </div>
        )}

        <div className="form-actions">
          {!isAuthenticated ? (
            <Link to="/login" className="btn btn-primary">
              Sign in to Apply
            </Link>
          ) : existingApp ? (
            <button type="button" className="btn btn-secondary" disabled>
              Already Applied
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={!windowInfo.isOpen || isSubmitting}
              onClick={() => void apply(exam.id)}
            >
              {isSubmitting ? 'Submitting Application...' : 'Apply Now'}
            </button>
          )}

          {isAuthenticated && (
            <Link to="/dashboard" className="btn btn-outline">
              Go to Dashboard
            </Link>
          )}
        </div>
      </Card>
    </div>
  );
}
