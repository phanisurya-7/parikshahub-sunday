import { apiRequest } from './client';
import {
  UpdateCandidateProfilePayload,
  UpdateCandidateProfileResponse,
} from '../types/api';

export function updateMyProfile(
  payload: UpdateCandidateProfilePayload
): Promise<UpdateCandidateProfileResponse> {
  return apiRequest<UpdateCandidateProfileResponse>('/api/candidates/me', {
    method: 'PATCH',
    body: payload,
  });
}
