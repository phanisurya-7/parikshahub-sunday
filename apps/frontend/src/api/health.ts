import { apiRequest } from './client';
import { HealthResponse } from '../types/api';

export function fetchSystemHealth(): Promise<HealthResponse> {
  return apiRequest<HealthResponse>('/api/health');
}
