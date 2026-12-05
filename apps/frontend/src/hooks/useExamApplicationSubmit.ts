import { useCallback, useRef, useState } from 'react';
import { submitExamApplication } from '../api/applications';
import { ApiClientError } from '../api/client';
import { ApplicationItem } from '../types/api';

export interface SubmissionFeedback {
  type: 'success' | 'warning' | 'error';
  title: string;
  message: string;
  examId: string;
  application?: ApplicationItem;
  retryable?: boolean;
}

/**
 * Shared hook for submitting an exam application (`POST /api/applications`)
 * with synchronous double-click protection and structured API error mapping.
 */
export function useExamApplicationSubmit(onSubmitted?: () => Promise<void> | void) {
  const inFlightRef = useRef<string | null>(null);
  const [submittingExamId, setSubmittingExamId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<SubmissionFeedback | null>(null);

  const apply = useCallback(
    async (examId: string) => {
      if (inFlightRef.current !== null) {
        return;
      }

      inFlightRef.current = examId;
      setSubmittingExamId(examId);
      setFeedback(null);

      try {
        const response = await submitExamApplication({ examId });
        const app = response.application;

        setFeedback({
          type: 'success',
          title: 'Application Submitted',
          message: `Application ${app.applicationNumber} has been created with status ${app.status.replace(/_/g, ' ')}.`,
          examId,
          application: app,
          retryable: false,
        });

        await onSubmitted?.();
      } catch (err) {
        if (err instanceof ApiClientError) {
          if (err.status === 409) {
            setFeedback({
              type: 'warning',
              title: 'Already Applied',
              message:
                err.message || 'You have already submitted an application for this examination.',
              examId,
              retryable: false,
            });
          } else if (err.status === 400 || err.status === 404) {
            setFeedback({
              type: 'error',
              title: 'Examination Unavailable',
              message: err.message,
              examId,
              retryable: false,
            });
          } else {
            setFeedback({
              type: 'error',
              title: 'Submission Failed',
              message: err.message || 'Server error while submitting your application.',
              examId,
              retryable: true,
            });
          }
        } else {
          setFeedback({
            type: 'error',
            title: 'Network Error',
            message: 'Unable to reach the server. Please check your connection and try again.',
            examId,
            retryable: true,
          });
        }
      } finally {
        inFlightRef.current = null;
        setSubmittingExamId(null);
      }
    },
    [onSubmitted]
  );

  const clearFeedback = useCallback(() => setFeedback(null), []);

  return {
    submittingExamId,
    feedback,
    apply,
    clearFeedback,
  };
}
