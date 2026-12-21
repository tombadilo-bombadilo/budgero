import { describe, expect, it } from 'vitest';
import {
  MAX_RECEIPT_PDF_BYTES,
  isPdfReceipt,
  readReceiptFile,
  receiptFileProblem,
  receiptPdfName,
} from './receipt-file';

const bytes = (text: string) => new TextEncoder().encode(text);
const pdf = (content: BlobPart = '%PDF-1.7\n…', type = 'application/pdf', name = 'invoice.pdf') =>
  new File([content], name, { type });

describe('receipt files', () => {
  it('tells a stored PDF from a photo', () => {
    expect(isPdfReceipt(bytes('%PDF-1.7'))).toBe(true);
    expect(isPdfReceipt(bytes('\n\n%PDF-1.4'))).toBe(true);
    expect(isPdfReceipt(new Uint8Array([0xff, 0xd8, ...bytes('%PDF-1.7')]))).toBe(false);
    expect(isPdfReceipt(new Uint8Array())).toBe(false);
  });

  it('accepts photos and PDFs', async () => {
    expect(await receiptFileProblem(new File(['x'], 'a.png', { type: 'image/png' }))).toBeNull();
    expect(await receiptFileProblem(pdf())).toBeNull();
    // Some file managers send no type.
    expect(await receiptFileProblem(pdf('%PDF-1.7', '', 'INVOICE.PDF'))).toBeNull();
  });

  it('names what is wrong with the others', async () => {
    expect(await receiptFileProblem(new File(['x'], 'a.docx'))).toBe('type');
    expect(await receiptFileProblem(pdf('not a pdf'))).toBe('broken');
    expect(await receiptFileProblem(pdf(new Uint8Array(MAX_RECEIPT_PDF_BYTES + 1)))).toBe('size');
  });

  it('stores a PDF unchanged', async () => {
    expect([...(await readReceiptFile(pdf('%PDF-1.7')))]).toEqual([...bytes('%PDF-1.7')]);
  });

  it('names the download after the warranty', () => {
    expect(receiptPdfName('Laptop: 3/5 years')).toBe('Laptop 3 5 years.pdf');
    expect(receiptPdfName(' ')).toBe('receipt.pdf');
  });
});
