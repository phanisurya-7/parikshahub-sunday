import { describe, expect, it } from 'vitest';
import { calculateBackoffMs } from '../outbox/relay';
import { validateFileContentSignature } from '../services/answerSheet.service';
import {
  initiateUploadSchema,
  quarantineReviewSchema,
  uploadChunkBodySchema,
} from '../validators/answerSheet.validator';

describe('Answer Sheet Validation & Signature Unit Tests', () => {
  it('accepts valid initiate upload payloads and lowercases SHA-256 checksums', () => {
    const parsed = initiateUploadSchema.safeParse({
      examId: '11111111-1111-4111-8111-111111111111',
      applicationId: '22222222-2222-4222-8222-222222222222',
      mimeType: 'application/json',
      totalChunks: 2,
      totalSizeBytes: 512,
      expectedSha256: 'A'.repeat(64),
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.expectedSha256).toBe('a'.repeat(64));
    }
  });

  it('rejects malformed checksums and unsupported mimeTypes', () => {
    const badSha = initiateUploadSchema.safeParse({
      examId: '11111111-1111-4111-8111-111111111111',
      applicationId: '22222222-2222-4222-8222-222222222222',
      mimeType: 'application/json',
      totalChunks: 1,
      totalSizeBytes: 100,
      expectedSha256: 'not-a-sha256',
    });
    expect(badSha.success).toBe(false);

    const badMime = initiateUploadSchema.safeParse({
      examId: '11111111-1111-4111-8111-111111111111',
      applicationId: '22222222-2222-4222-8222-222222222222',
      mimeType: 'text/plain',
      totalChunks: 1,
      totalSizeBytes: 100,
      expectedSha256: 'b'.repeat(64),
    });
    expect(badMime.success).toBe(false);
  });

  it('validates PDF, PNG, JPEG, and JSON magic signatures and rejects corrupt headers', () => {
    expect(validateFileContentSignature('application/pdf', Buffer.from('%PDF-1.4\n...'))).toBeNull();
    expect(validateFileContentSignature('application/pdf', Buffer.from('NOT-A-PDF'))).toContain(
      'Corrupt PDF'
    );

    const pngValid = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(validateFileContentSignature('image/png', pngValid)).toBeNull();
    expect(validateFileContentSignature('image/png', Buffer.from([1, 2, 3]))).toContain(
      'Corrupt PNG'
    );

    const jpgValid = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    expect(validateFileContentSignature('image/jpeg', jpgValid)).toBeNull();
    expect(validateFileContentSignature('image/jpeg', Buffer.from([0x00, 0x00, 0x00]))).toContain(
      'Corrupt JPEG'
    );

    expect(
      validateFileContentSignature('application/json', Buffer.from('{"responses":{"Q1":"A"}}'))
    ).toBeNull();
    expect(validateFileContentSignature('application/json', Buffer.from('{bad-json'))).toContain(
      'malformed JSON'
    );
  });

  it('validates chunk and quarantine review schemas and bounds outbox backoff', () => {
    expect(uploadChunkBodySchema.safeParse({ dataBase64: 'AQID' }).success).toBe(true);
    expect(quarantineReviewSchema.safeParse({ decision: 'APPROVED', note: 'Verified' }).success).toBe(
      true
    );
    expect(quarantineReviewSchema.safeParse({ decision: 'UNKNOWN' }).success).toBe(false);

    expect(calculateBackoffMs(1, 2000, 10000)).toBe(2000);
    expect(calculateBackoffMs(4, 2000, 10000)).toBe(10000);
  });
});
