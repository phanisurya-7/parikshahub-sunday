import { API_BASE_URL, ApiClientError, apiRequest } from './client';
import { AdmitCardMetaResponse } from '../types/api';

/**
 * Fetches authenticated candidate admit-card metadata for a confirmed application.
 */
export function fetchAdmitCardMeta(applicationId: string): Promise<AdmitCardMetaResponse> {
  return apiRequest<AdmitCardMetaResponse>(`/api/ops/admit-cards/${applicationId}`);
}

function parseDownloadFilename(contentDisposition: string | null, fallbackName: string): string {
  if (!contentDisposition) {
    return fallbackName;
  }

  const quotedMatch = /filename="([^"]+)"/i.exec(contentDisposition);
  if (quotedMatch?.[1]) {
    return quotedMatch[1];
  }

  const plainMatch = /filename=([^;\s]+)/i.exec(contentDisposition);
  if (plainMatch?.[1]) {
    return plainMatch[1];
  }

  return fallbackName;
}

export interface DownloadedAdmitCardPdf {
  blob: Blob;
  filename: string;
  version: string | null;
}

/**
 * Downloads the verified admit-card PDF using credentials: 'include' (HttpOnly JWT cookie)
 * and returns a Blob + resolved filename without touching JSON-only apiRequest parsing.
 */
export async function downloadAdmitCardPdf(
  applicationId: string
): Promise<DownloadedAdmitCardPdf> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/ops/admit-cards/${applicationId}/download`, {
      method: 'GET',
      credentials: 'include',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to reach the ParikshaHub server';
    throw new ApiClientError(0, message);
  }

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

  if (!response.ok) {
    let errorMessage = `Failed to download admit card (HTTP ${response.status})`;
    if (contentType.includes('application/json')) {
      try {
        const body = (await response.json()) as { error?: string };
        if (body?.error) {
          errorMessage = body.error;
        }
      } catch {
        // Ignore malformed JSON error payload and fall back to HTTP status text
      }
    }
    throw new ApiClientError(response.status, errorMessage);
  }

  if (!contentType.includes('application/pdf')) {
    throw new ApiClientError(
      response.status,
      'Unexpected response format received instead of an admit card PDF.'
    );
  }

  const buffer = await response.arrayBuffer();
  const blob = new Blob([buffer], { type: 'application/pdf' });
  const filename = parseDownloadFilename(
    response.headers.get('content-disposition'),
    `admit-card-${applicationId}.pdf`
  );

  return {
    blob,
    filename,
    version: response.headers.get('x-admit-card-version'),
  };
}

/**
 * Triggers a browser download for a PDF Blob and cleans up the temporary object URL.
 */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
