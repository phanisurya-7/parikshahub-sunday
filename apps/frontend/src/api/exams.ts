import { apiRequest } from './client';
import { ExamDetailResponse, ExamListResponse } from '../types/api';

export function fetchOpenExams(): Promise<ExamListResponse> {
  return apiRequest<ExamListResponse>('/api/exams');
}

export function fetchExamById(examId: string): Promise<ExamDetailResponse> {
  return apiRequest<ExamDetailResponse>(`/api/exams/${encodeURIComponent(examId)}`);
}
