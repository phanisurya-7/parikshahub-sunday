import crypto from 'crypto';

export interface AdmitCardPdfInput {
  candidateName: string;
  applicationNumber: string;
  examTitle: string;
  examCode: string;
  rollNumber: string;
  centreCode: string;
  centreName: string;
  centreAddress: string;
  district: string;
  seatNumber: string;
  version: number;
  issuedAt: Date;
}

function toPdfAscii(value: string): string {
  return value
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/\s+/g, ' ')
    .trim();
}

function wrapText(text: string, maxChars = 70): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) {
    return [clean];
  }
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if ((current + ' ' + word).trim().length > maxChars) {
      if (current) lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Generates a deterministic, standards-compliant PDF 1.4 admit card document
 * containing only verified persisted fields (no invented date or shift values).
 */
export function renderAdmitCardPdf(input: AdmitCardPdfInput): Buffer {
  const issuedIso = input.issuedAt.toISOString();
  const addressLines = wrapText(`${input.centreAddress}, ${input.district}`, 64);

  const ops: string[] = [
    'BT',
    '/F2 16 Tf',
    '54 748 Td',
    `(PARIKSHAHUB - EXAMINATION ADMIT CARD) Tj`,
    '/F1 10 Tf',
    '0 -20 Td',
    `(Official Candidate Hall Ticket | Version v${input.version}) Tj`,
    '0 -28 Td',
    '/F2 11 Tf',
    `(Candidate Details) Tj`,
    '/F1 10 Tf',
    '0 -18 Td',
    `(Candidate Name: ${toPdfAscii(input.candidateName)}) Tj`,
    '0 -16 Td',
    `(Application Number: ${toPdfAscii(input.applicationNumber)}) Tj`,
    '0 -24 Td',
    '/F2 11 Tf',
    `(Examination Details) Tj`,
    '/F1 10 Tf',
    '0 -18 Td',
    `(Exam Name: ${toPdfAscii(input.examTitle)}) Tj`,
    '0 -16 Td',
    `(Exam Code: ${toPdfAscii(input.examCode)}) Tj`,
    '0 -16 Td',
    `(Roll Number: ${toPdfAscii(input.rollNumber)}) Tj`,
    '0 -24 Td',
    '/F2 11 Tf',
    `(Allocated Examination Centre) Tj`,
    '/F1 10 Tf',
    '0 -18 Td',
    `(Centre: ${toPdfAscii(`${input.centreCode} - ${input.centreName}`)}) Tj`,
    '0 -16 Td',
    `(Seat Number: ${toPdfAscii(input.seatNumber)}) Tj`,
  ];

  addressLines.forEach((line, idx) => {
    ops.push('0 -16 Td');
    const prefix = idx === 0 ? 'Address: ' : '         ';
    ops.push(`(${toPdfAscii(prefix + line)}) Tj`);
  });

  ops.push(
    '0 -24 Td',
    '/F2 11 Tf',
    '(Issuance Metadata) Tj',
    '/F1 10 Tf',
    '0 -18 Td',
    `(Admit Card Version: v${input.version}) Tj`,
    '0 -16 Td',
    `(Issued At (UTC): ${toPdfAscii(issuedIso)}) Tj`,
    'ET'
  );

  const contentStream = ops.join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${Buffer.byteLength(contentStream, 'ascii')} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'ascii');
}

export function computeSha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}
