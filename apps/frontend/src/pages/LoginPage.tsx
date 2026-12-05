import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { loginCandidate } from '../api/auth';
import { ApiClientError } from '../api/client';
import { Card } from '../components/ui/Card';
import { EyeIcon, EyeOffIcon, ShieldCheckIcon } from '../components/ui/Icons';
import { StatusBanner } from '../components/ui/StatusBanner';
import { useAuth } from '../context/AuthContext';

export function LoginPage() {
  const navigate = useNavigate();
  const { refreshUser } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const clearFieldError = (field: string) => {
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
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      errors.email = ['Please enter a valid email address'];
    }
    if (password.length === 0) {
      errors.password = ['Password is required'];
    }
    return errors;
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    const clientErrors = validateClientSide();
    if (Object.keys(clientErrors).length > 0) {
      setFieldErrors(clientErrors);
      setFormError('Please enter a valid email and password.');
      return;
    }

    setSubmitting(true);
    setFieldErrors({});

    try {
      await loginCandidate({
        email: email.trim(),
        password,
      });

      // Confirm cookie-backed session via GET /api/auth/me before entering protected routes.
      const confirmedCandidate = await refreshUser();
      if (!confirmedCandidate) {
        setFormError(
          'Sign in succeeded, but your session could not be verified. Please ensure cookies are enabled.'
        );
        return;
      }

      navigate('/dashboard', { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFieldErrors(err.fieldErrors);
        setFormError(err.message);
      } else {
        setFormError('Unable to sign in right now. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const getFieldError = (field: string): string | undefined => fieldErrors[field]?.[0];

  return (
    <section className="auth-wrapper">
      <Card>
        <div className="card-header">
          <span className="hero-tag">Candidate Portal Access</span>
          <h1>Candidate Login</h1>
          <p>Sign in with your registered email and password to manage exam applications.</p>
        </div>

        {formError && <StatusBanner variant="error" title="Sign In Failed" message={formError} />}

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="portal-form">
          <div className="form-group">
            <label htmlFor="login-email">Email Address</label>
            <input
              id="login-email"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="asha.verma@example.com"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                clearFieldError('email');
              }}
              aria-invalid={Boolean(getFieldError('email'))}
              required
            />
            {getFieldError('email') && (
              <span className="field-error">{getFieldError('email')}</span>
            )}
          </div>

          <div className="form-group">
            <label htmlFor="login-password">Password</label>
            <div className="password-input-wrap">
              <input
                id="login-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                placeholder="Enter your password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  clearFieldError('password');
                }}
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

          <div className="auth-security-note">
            <ShieldCheckIcon className="icon-xs" />
            <span>Protected by HttpOnly cookie authentication.</span>
          </div>

          <div className="form-actions">
            <button type="submit" className="btn btn-primary btn-full" disabled={submitting}>
              {submitting ? 'Signing In...' : 'Sign In to Dashboard'}
            </button>
          </div>
        </form>

        <p className="auth-switch-link">
          New to ParikshaHub? <Link to="/register">Register as Candidate</Link>
        </p>
      </Card>
    </section>
  );
}
