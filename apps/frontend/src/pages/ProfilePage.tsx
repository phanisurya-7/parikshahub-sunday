import { FormEvent, useEffect, useState } from 'react';
import { updateMyProfile } from '../api/candidate';
import { ApiClientError } from '../api/client';
import { Card } from '../components/ui/Card';
import { Spinner } from '../components/ui/Spinner';
import { StatusBanner } from '../components/ui/StatusBanner';
import { useAuth } from '../context/AuthContext';

export function ProfilePage() {
  const { candidate, isLoading, refreshUser } = useAuth();

  const [fullName, setFullName] = useState(() => candidate?.fullName ?? '');
  const [phone, setPhone] = useState(() => candidate?.phone ?? '');
  const [dateOfBirth, setDateOfBirth] = useState(
    () => candidate?.dateOfBirth.slice(0, 10) ?? ''
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (candidate) {
      setFullName(candidate.fullName);
      setPhone(candidate.phone);
      setDateOfBirth(candidate.dateOfBirth.slice(0, 10));
    }
  }, [candidate]);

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

    if (fullName.trim().length < 2) {
      errors.fullName = ['Full name must be at least 2 characters'];
    }
    const phoneDigits = phone.replace(/\D/g, '').length;
    if (phoneDigits < 7 || phoneDigits > 15) {
      errors.phone = ['Phone number must contain between 7 and 15 digits'];
    }
    if (!dateOfBirth) {
      errors.dateOfBirth = ['Date of birth is required'];
    }

    return errors;
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setSuccessMessage(null);

    const clientErrors = validateClientSide();
    if (Object.keys(clientErrors).length > 0) {
      setFieldErrors(clientErrors);
      setFormError('Please correct the highlighted fields before saving.');
      return;
    }

    setSaving(true);
    setFieldErrors({});

    try {
      const response = await updateMyProfile({
        fullName: fullName.trim(),
        phone: phone.trim(),
        dateOfBirth,
      });

      // Refresh AuthContext so DashboardLayout header and Dashboard reflect updated details
      await refreshUser();
      setSuccessMessage(response.message || 'Profile updated successfully');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFieldErrors(err.fieldErrors);
        setFormError(err.message);
      } else {
        setFormError('Unable to update profile right now. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  if (isLoading || !candidate) {
    return (
      <Card>
        <Spinner label="Loading candidate profile..." />
      </Card>
    );
  }

  const getFieldError = (field: string): string | undefined => fieldErrors[field]?.[0];

  return (
    <div className="dashboard-stack profile-wrapper">
      <Card
        title="Candidate Profile"
        subtitle="Manage your personal contact information and date of birth"
      >
        <dl className="summary-list">
          <div>
            <dt>Candidate ID</dt>
            <dd>
              <code>{candidate.id}</code>
            </dd>
          </div>
          <div>
            <dt>Registered Email (Read-Only)</dt>
            <dd>{candidate.email}</dd>
          </div>
        </dl>

        {successMessage && (
          <StatusBanner variant="success" title="Profile Saved" message={successMessage} />
        )}

        {formError && (
          <StatusBanner variant="error" title="Could Not Update Profile" message={formError} />
        )}

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="portal-form">
          <div className="form-group">
            <label htmlFor="profile-fullName">Full Name</label>
            <input
              id="profile-fullName"
              name="fullName"
              type="text"
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                clearFieldError('fullName');
              }}
              aria-invalid={Boolean(getFieldError('fullName'))}
              required
            />
            {getFieldError('fullName') && (
              <span className="field-error">{getFieldError('fullName')}</span>
            )}
          </div>

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="profile-phone">Phone Number</label>
              <input
                id="profile-phone"
                name="phone"
                type="tel"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  clearFieldError('phone');
                }}
                aria-invalid={Boolean(getFieldError('phone'))}
                required
              />
              {getFieldError('phone') && (
                <span className="field-error">{getFieldError('phone')}</span>
              )}
            </div>

            <div className="form-group">
              <label htmlFor="profile-dateOfBirth">Date of Birth</label>
              <input
                id="profile-dateOfBirth"
                name="dateOfBirth"
                type="date"
                max={new Date().toISOString().slice(0, 10)}
                value={dateOfBirth}
                onChange={(e) => {
                  setDateOfBirth(e.target.value);
                  clearFieldError('dateOfBirth');
                }}
                aria-invalid={Boolean(getFieldError('dateOfBirth'))}
                required
              />
              {getFieldError('dateOfBirth') && (
                <span className="field-error">{getFieldError('dateOfBirth')}</span>
              )}
            </div>
          </div>

          <p className="profile-readonly-note">
            Email address and Candidate ID are fixed account identifiers and cannot be modified
            here.
          </p>

          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving Changes...' : 'Save Profile Changes'}
            </button>
          </div>
        </form>
      </Card>
    </div>
  );
}
