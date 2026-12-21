import { compressReceiptImage } from '@shared/lib/image-compression';

/**
 * A warranty's receipt is one stored file: a photo (recompressed to JPEG) or a
 * PDF kept as it is. It is part of the budget file, so PDFs have a size limit.
 */
export const RECEIPT_ACCEPT = 'image/*,application/pdf';
export const MAX_RECEIPT_PDF_BYTES = 3 * 1024 * 1024;

const PDF_MARK = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
/** Readers accept the mark anywhere in the first KB. */
const PDF_MARK_WINDOW = 1024;

/** Whether a stored receipt is a PDF. Everything else is a JPEG. */
export function isPdfReceipt(data: Uint8Array): boolean {
  if (data[0] === 0xff && data[1] === 0xd8) return false; // JPEG
  const end = Math.min(data.length, PDF_MARK_WINDOW) - PDF_MARK.length;
  for (let start = 0; start <= end; start += 1) {
    if (PDF_MARK.every((byte, index) => data[start + index] === byte)) return true;
  }
  return false;
}

export function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || (!file.type && /\.pdf$/i.test(file.name));
}

export type ReceiptFileProblem = 'type' | 'size' | 'broken';

/** Why `file` can't be a receipt, or null when it can. */
export async function receiptFileProblem(file: File): Promise<ReceiptFileProblem | null> {
  if (file.type.startsWith('image/')) return null;
  if (!isPdfFile(file)) return 'type';
  if (file.size > MAX_RECEIPT_PDF_BYTES) return 'size';
  const head = new Uint8Array(await file.slice(0, PDF_MARK_WINDOW).arrayBuffer());
  return isPdfReceipt(head) ? null : 'broken';
}

/** The bytes to store for a picked receipt file. */
export async function readReceiptFile(file: File): Promise<Uint8Array> {
  return isPdfFile(file) ? new Uint8Array(await file.arrayBuffer()) : compressReceiptImage(file);
}

/** "Laptop: 3 years" → "Laptop 3 years.pdf". */
export function receiptPdfName(warrantyName: string): string {
  const safe = warrantyName
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${safe || 'receipt'}.pdf`;
}
