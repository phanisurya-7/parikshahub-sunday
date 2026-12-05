import { apiRequest } from './client';
import {
  ApplicationListResponse,
  CreateApplicationPayload,
  CreateApplicationResponse,
} from '../types/api';

export function fetchMyApplications(): Promise<ApplicationListResponse> {
  return apiRequest<ApplicationListResponse>('/api/applications/me');
}

export function submitExamApplication(
  payload: CreateApplicationPayload
): Promise<CreateApplicationResponse> {
  return apiRequest<CreateApplicationResponse>('/api/applications', {
    method: 'POST',
    body: payload,
  });
}
