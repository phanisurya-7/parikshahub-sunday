import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchOpenExams } from '../api/exams';
import { fetchSystemHealth } from '../api/health';
import { Badge } from '../components/ui/Badge';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import {
  ClipboardCheckIcon,
  CreditCardIcon,
  DocumentIcon,
  GovBuildingIllustration,
  HelpCircleIcon,
  ShieldCheckIcon,
  UserIcon,
} from '../components/ui/Icons';
import { Spinner } from '../components/ui/Spinner';
import { StatusBanner } from '../components/ui/StatusBanner';
import { ExamItem, HealthResponse } from '../types/api';

const TRUST_INDICATORS = [
  {
    title: 'Secure & Reliable',
    description: 'Bcrypt-hashed passwords and HttpOnly cookie sessions protect candidate accounts.',
    icon: ShieldCheckIcon,
  },
  {
    title: 'Online Application',
    description: 'Submit examination applications digitally with unique Application Numbers.',
    icon: DocumentIcon,
  },
  {
    title: 'Digital Payment',
    description: 'Idempotent fee processing with verified transaction status confirmation.',
    icon: CreditCardIcon,
  },
  {
    title: 'Application Tracking',
    description: 'Track application progress from Draft to Confirmed in one dashboard.',
    icon: ClipboardCheckIcon,
  },
];

const HOW_IT_WORKS_STEPS = [
  {
    step: '01',
    title: 'Register',
    description:
      'Create your candidate profile once with your legal name, email, date of birth, and phone.',
  },
  {
    step: '02',
    title: 'Apply for Examination',
    description:
      'Select an active examination during its application window to generate your Application Number.',
  },
  {
    step: '03',
    title: 'Pay Examination Fee',
    description:
      'Complete fee verification securely without duplicate charges or amount tampering.',
  },
  {
    step: '04',
    title: 'Track Application',
    description:
      'Monitor real-time application and payment confirmation statuses from your portal dashboard.',
  },
];

const SERVICES = [
  {
    title: 'Candidate Enrollment',
    description: 'One-time registration and profile updates for upcoming examination cycles.',
    to: '/register',
    cta: 'Register Now',
    icon: UserIcon,
  },
  {
    title: 'Candidate Sign In',
    description: 'Access your personal dashboard, submitted applications, and payment records.',
    to: '/login',
    cta: 'Login to Portal',
    icon: ShieldCheckIcon,
  },
  {
    title: 'Examination Catalog',
    description: 'Check open examination schedules, fee amounts, and closing deadlines.',
    to: '/exams',
    cta: 'Browse Exams',
    icon: ClipboardCheckIcon,
  },
  {
    title: 'Candidate Support',
    description: 'Review portal guidelines, cookie security notices, and submission steps.',
    to: '/#help-support',
    cta: 'View Support',
    icon: HelpCircleIcon,
  },
];

export function LandingPage() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthLoading, setHealthLoading] = useState<boolean>(true);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [exams, setExams] = useState<ExamItem[]>([]);
  const [examsLoading, setExamsLoading] = useState<boolean>(true);

  const loadPortalData = useCallback(async () => {
    setHealthLoading(true);
    setHealthError(null);
    setExamsLoading(true);

    const [healthResult, examsResult] = await Promise.allSettled([
      fetchSystemHealth(),
      fetchOpenExams(),
    ]);

    if (healthResult.status === 'fulfilled') {
      setHealth(healthResult.value);
    } else {
      setHealth(null);
      setHealthError(
        healthResult.reason instanceof Error
          ? healthResult.reason.message
          : 'Unable to reach backend server'
      );
    }
    setHealthLoading(false);

    if (examsResult.status === 'fulfilled') {
      setExams(examsResult.value.exams.slice(0, 3));
    } else {
      setExams([]);
    }
    setExamsLoading(false);
  }, []);

  useEffect(() => {
    void loadPortalData();
  }, [loadPortalData]);

  const backendConnected = health !== null && !healthError;

  return (
    <div className="page-stack">
      {/* Hero Section */}
      <section className="hero-banner">
        <div className="hero-copy">
          <span className="hero-tag">Official Candidate Services · ParikshaHub</span>
          <h1>Apply for Government Examinations Online</h1>
          <p className="hero-lead">
            Register once, apply for active national and state examinations, complete examination
            fee payments, and track your application status securely from one unified portal.
          </p>
          <div className="hero-actions">
            <Link to="/register" className="btn btn-primary">
              Register as Candidate
            </Link>
            <Link to="/login" className="btn btn-accent">
              Candidate Login
            </Link>
            <a href="#how-to-apply" className="btn btn-outline">
              How It Works
            </a>
          </div>
        </div>

        <div className="hero-visual">
          <div className="hero-illustration-frame">
            <GovBuildingIllustration />
            <p className="hero-visual-caption">
              Centralized Examination &amp; Application Portal
            </p>
          </div>
        </div>
      </section>

      {/* Trust Indicators */}
      <section aria-label="Portal Trust Indicators" className="trust-grid">
        {TRUST_INDICATORS.map((item) => {
          const Icon = item.icon;
          return (
            <article key={item.title} className="trust-card">
              <div className="trust-icon">
                <Icon className="icon-md" />
              </div>
              <div>
                <h3>{item.title}</h3>
                <p>{item.description}</p>
              </div>
            </article>
          );
        })}
      </section>

      {/* How It Works */}
      <section id="how-to-apply" className="steps-section">
        <div className="section-heading">
          <h2>How It Works</h2>
          <p>Complete your examination application in four simple, transparent steps.</p>
        </div>

        <div className="steps-grid">
          {HOW_IT_WORKS_STEPS.map((item) => (
            <article key={item.step} className="step-card">
              <span className="step-number">Step {item.step}</span>
              <h3>{item.title}</h3>
              <p>{item.description}</p>
            </article>
          ))}
        </div>
      </section>

      {/* Available Examinations Preview + Live Portal Connectivity */}
      <section className="portal-split-section">
        <Card
          title="Available Examinations"
          subtitle="Currently open examinations accepting online applications"
          headerAction={
            <Link to="/exams" className="btn btn-outline btn-sm">
              View All
            </Link>
          }
        >
          {examsLoading ? (
            <Spinner label="Loading open examinations..." />
          ) : exams.length === 0 ? (
            <EmptyState
              title="No Open Examinations Right Now"
              description="Active examinations published by the administrator will appear here automatically."
              icon={<ClipboardCheckIcon className="icon-md" />}
            />
          ) : (
            <ul className="exam-preview-list">
              {exams.map((exam) => (
                <li key={exam.id} className="exam-preview-item">
                  <div>
                    <div className="exam-preview-top">
                      <span className="exam-code-tag">{exam.examCode}</span>
                      <Badge variant="success">{exam.status}</Badge>
                    </div>
                    <h3 className="exam-preview-title">{exam.title}</h3>
                    <p className="exam-preview-meta">
                      Closes {new Date(exam.applicationEndDate).toLocaleDateString()} · Fee ₹
                      {exam.applicationFee}
                    </p>
                  </div>
                  <Link to="/login" className="btn btn-secondary btn-sm">
                    Apply
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card
          title="Portal System Connectivity"
          subtitle="Live backend, PostgreSQL, Redis, and storage health"
          headerAction={
            healthLoading ? (
              <Badge variant="warning">Checking...</Badge>
            ) : backendConnected ? (
              <Badge variant="success">Connected</Badge>
            ) : (
              <Badge variant="danger">Disconnected</Badge>
            )
          }
        >
          {healthError && (
            <StatusBanner
              variant="error"
              title="Backend Unreachable"
              message={`Could not connect to backend: ${healthError}`}
            />
          )}

          {health && (
            <>
              <ul className="service-list">
                {Object.entries(health.services).map(([name, info]) => (
                  <li key={name} className="service-item">
                    <div>
                      <strong className="service-name">{name}</strong>
                      {info.detail && <p className="service-detail">{info.detail}</p>}
                    </div>
                    <Badge variant={info.status === 'up' ? 'success' : 'danger'}>
                      {info.status.toUpperCase()}
                    </Badge>
                  </li>
                ))}
              </ul>
              <p className="timestamp">
                Overall: <strong>{health.status.toUpperCase()}</strong> · Checked{' '}
                {new Date(health.timestamp).toLocaleTimeString()}
              </p>
            </>
          )}

          <button
            type="button"
            className="btn btn-outline btn-full"
            onClick={() => void loadPortalData()}
            disabled={healthLoading}
          >
            {healthLoading ? 'Checking...' : 'Refresh Status'}
          </button>
        </Card>
      </section>

      {/* Examination Services */}
      <section className="steps-section">
        <div className="section-heading">
          <h2>Examination Services</h2>
          <p>Quick access to essential candidate registration and application services.</p>
        </div>

        <div className="steps-grid">
          {SERVICES.map((service) => {
            const Icon = service.icon;
            const isAnchor = service.to.startsWith('/#');
            return (
              <article key={service.title} className="service-feature-card">
                <div className="service-feature-icon">
                  <Icon className="icon-md" />
                </div>
                <h3>{service.title}</h3>
                <p>{service.description}</p>
                {isAnchor ? (
                  <a href={service.to} className="service-feature-link">
                    {service.cta} →
                  </a>
                ) : (
                  <Link to={service.to} className="service-feature-link">
                    {service.cta} →
                  </Link>
                )}
              </article>
            );
          })}
        </div>
      </section>

      {/* Help & Support */}
      <section id="help-support">
        <Card
          title="Help &amp; Support"
          subtitle="Candidate guidance and security information"
        >
          <div className="support-grid">
            <div>
              <h3 className="support-heading">Before You Apply</h3>
              <p className="support-text">
                Ensure your full name and date of birth match your government photo ID. Once
                registered, sign in with your email and password to submit applications.
              </p>
            </div>
            <div>
              <h3 className="support-heading">Session &amp; Payment Safety</h3>
              <p className="support-text">
                Authentication uses secure HttpOnly cookies (never browser localStorage). Payment
                fees are fetched directly from official examination records on the server.
              </p>
            </div>
          </div>
        </Card>
      </section>
    </div>
  );
}
