import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { registerCandidate } from '../api/auth';
import { ApiClientError } from '../api/client';
import { Card } from '../components/ui/Card';
import { EyeIcon, EyeOffIcon } from '../components/ui/Icons';
import { StatusBanner } from '../components/ui/StatusBanner';
import { CandidateProfile } from '../types/api';

interface FormState {
  fullName: string;
  email: string;
  phone: string;
  dateOfBirth: string;
  password: string;
  confirmPassword: string;
}

const INITIAL_FORM: FormState = {
  fullName: '',
  email: '',
  phone: '',
  dateOfBirth: '',
  password: '',
  confirmPassword: '',
};

export function RegisterPage() {
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [registeredCandidate, setRegisteredCandidate] = useState<CandidateProfile | null>(null);

  const updateField = (field: keyof FormState, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const validateClientSide = (): Record<string, string[]> => {
    const errors: Record<string, string[]> = {};

    if (form.fullName.trim().length < 2) {
      errors.fullName = ['Full name must be at least 2 characters'];
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      errors.email = ['Please enter a valid email address'];
    }
    const phoneDigits = form.phone.replace(/\D/g, '').length;
    if (phoneDigits < 7 || phoneDigits > 15) {
      errors.phone = ['Phone number must contain between 7 and 15 digits'];
    }
    if (!form.dateOfBirth) {
      errors.dateOfBirth = ['Date of birth is required'];
    }
    if (form.password.length < 8) {
      errors.password = ['Password must be at least 8 characters'];
    }
    if (form.confirmPassword !== form.password) {
      errors.confirmPassword = ['Passwords do not match'];
    }

    return errors;
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    const clientErrors = validateClientSide();
    if (Object.keys(clientErrors).length > 0) {
      setFieldErrors(clientErrors);
      setFormError('Please correct the highlighted fields before submitting.');
      return;
    }

    setSubmitting(true);
    setFieldErrors({});

    try {
      const response = await registerCandidate({
        fullName: form.fullName.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        dateOfBirth: form.dateOfBirth,
        password: form.password,
      });
      setRegisteredCandidate(response.candidate);
      setForm(INITIAL_FORM);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFieldErrors(err.fieldErrors);
        setFormError(err.message);
      } else {
        setFormError('Unexpected error while creating your candidate profile.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const getFieldError = (field: string): string | undefined => fieldErrors[field]?.[0];

  if (registeredCandidate) {
    return (
      <section className="form-wrapper">
        <Card>
          <StatusBanner
            variant="success"
            title="Registration Successful"
            message="Your ParikshaHub candidate profile has been created securely. You may now sign in."
          />

          <dl className="summary-list">
            <div>
              <dt>Candidate ID</dt>
              <dd>
                <code>{registeredCandidate.id}</code>
              </dd>
            </div>
            <div>
              <dt>Full Name</dt>
              <dd>{registeredCandidate.fullName}</dd>
            </div>
            <div>
              <dt>Email</dt>
              <dd>{registeredCandidate.email}</dd>
            </div>
            <div>
              <dt>Phone</dt>
              <dd>{registeredCandidate.phone}</dd>
            </div>
            <div>
              <dt>Date of Birth</dt>
              <dd>{registeredCandidate.dateOfBirth.slice(0, 10)}</dd>
            </div>
          </dl>

          <div className="form-actions">
            <Link to="/login" className="btn btn-primary">
              Proceed to Login
            </Link>
            <Link to="/" className="btn btn-secondary">
              Back to Portal Home
            </Link>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setRegisteredCandidate(null)}
            >
              Register Another Candidate
            </button>
          </div>
        </Card>
      </section>
    );
  }

  return (
    <section className="form-wrapper">
      <Card>
        <div className="card-header">
          <span className="hero-tag">New Candidate Enrollment</span>
          <h1>Candidate Registration</h1>
          <p>
            Enter your personal details exactly as they appear on your official identity documents.
          </p>
        </div>

        {formError && <StatusBanner variant="error" title="Registration Error" message={formError} />}

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="portal-form">
          <div className="form-group">
            <label htmlFor="fullName">Full Name</label>
            <input
              id="fullName"
              name="fullName"
              type="text"
              autoComplete="name"
              placeholder="e.g. Asha Verma"
              value={form.fullName}
              onChange={(e) => updateField('fullName', e.target.value)}
              aria-invalid={Boolean(getFieldError('fullName'))}
              required
            />
            {getFieldError('fullName') && (
              <span className="field-error">{getFieldError('fullName')}</span>
            )}
          </div>

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="email">Email Address</label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="asha.verma@example.com"
                value={form.email}
                onChange={(e) => updateField('email', e.target.value)}
                aria-invalid={Boolean(getFieldError('email'))}
                required
              />
              {getFieldError('email') && (
                <span className="field-error">{getFieldError('email')}</span>
              )}
            </div>

            <div className="form-group">
              <label htmlFor="phone">Phone Number</label>
              <input
                id="phone"
                name="phone"
                type="tel"
                autoComplete="tel"
                placeholder="+91 9876543210"
                value={form.phone}
                onChange={(e) => updateField('phone', e.target.value)}
                aria-invalid={Boolean(getFieldError('phone'))}
                required
              />
              {getFieldError('phone') && (
                <span className="field-error">{getFieldError('phone')}</span>
              )}
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="dateOfBirth">Date of Birth</label>
            <input
              id="dateOfBirth"
              name="dateOfBirth"
              type="date"
              autoComplete="bday"
              max={new Date().toISOString().slice(0, 10)}
              value={form.dateOfBirth}
              onChange={(e) => updateField('dateOfBirth', e.target.value)}
              aria-invalid={Boolean(getFieldError('dateOfBirth'))}
              required
            />
            {getFieldError('dateOfBirth') && (
              <span className="field-error">{getFieldError('dateOfBirth')}</span>
            )}
          </div>

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="password">Password</label>
              <div className="password-input-wrap">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="Minimum 8 characters"
                  value={form.password}
                  onChange={(e) => updateField('password', e.target.value)}
                  aria-invalid={Boolean(getFieldError('password'))}
                  required
                />
                <button
                  type="button"
                  className="password-toggle-btn"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((prev) => !prev)}
                >
                  {showPassword ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>
              {getFieldError('password') && (
                <span className="field-error">{getFieldError('password')}</span>
              )}
            </div>

            <div className="form-group">
              <label htmlFor="confirmPassword">Confirm Password</label>
              <input
                id="confirmPassword"
                name="confirmPassword"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="Re-enter password"
                value={form.confirmPassword}
                onChange={(e) => updateField('confirmPassword', e.target.value)}
                aria-invalid={Boolean(getFieldError('confirmPassword'))}
                required
              />
              {getFieldError('confirmPassword') && (
                <span className="field-error">{getFieldError('confirmPassword')}</span>
              )}
            </div>
          </div>

          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Submitting Registration...' : 'Create Candidate Account'}
            </button>
            <Link to="/" className="btn btn-secondary">
              Cancel
            </Link>
          </div>
        </form>

        <p className="auth-switch-link">
          Already registered on ParikshaHub? <Link to="/login">Sign in to your account</Link>
        </p>
      </Card>
    </section>
  );
}
