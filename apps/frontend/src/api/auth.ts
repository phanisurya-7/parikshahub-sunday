import { apiRequest } from './client';
import {
  GetCurrentCandidateResponse,
  LoginCandidatePayload,
  LoginCandidateResponse,
  LogoutResponse,
  RegisterCandidatePayload,
  RegisterCandidateResponse,
} from '../types/api';

export function registerCandidate(
  payload: RegisterCandidatePayload
): Promise<RegisterCandidateResponse> {
  return apiRequest<RegisterCandidateResponse>('/api/auth/register', {
    method: 'POST',
    body: payload,
  });
}

export function loginCandidate(
  payload: LoginCandidatePayload
): Promise<LoginCandidateResponse> {
  return apiRequest<LoginCandidateResponse>('/api/auth/login', {
    method: 'POST',
    body: payload,
  });
}

export function fetchCurrentCandidate(): Promise<GetCurrentCandidateResponse> {
  return apiRequest<GetCurrentCandidateResponse>('/api/auth/me');
}

export function logoutCandidate(): Promise<LogoutResponse> {
  return apiRequest<LogoutResponse>('/api/auth/logout', {
    method: 'POST',
  });
}
