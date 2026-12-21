import { describe, expect, it, vi } from 'vitest';
import { UnsupportedImportFileError } from './constants';
import { parseImportFile } from './parse-import-file';

// The PDF path: pdf.js only has to report a text layer; the table itself
// comes from the (mocked) table extractor.
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: 'worker.mjs' },
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({ getTextContent: async () => ({ items: [{ str: 'Date' }] }) }),
    }),
  }),
}));
vi.mock('./pdf-parser', () => {
  const table = {
    allRows: [
      ['Date', 'Payee', 'Amount'],
      ['2026-12-01', 'Employer Ltd', '2,850.00'],
      ['2026-12-02', 'Fresh Market', '-64.35'],
    ],
    suggestedHeaderIndex: 0,
  };
  return { extractTablesFromPDF: async () => [table], mergeExtractedTables: () => table };
});

describe('parseImportFile', () => {
  it("fills a PDF's rows from the suggested header without a header click", async () => {
    const file = new File(['%PDF-1.4'], 'statement.pdf', { type: 'application/pdf' });
    const result = await parseImportFile(file, 0);
    expect(result.pdfTable?.suggestedHeaderIndex).toBe(0);
    expect(result.data.headers).toEqual(['Date', 'Payee', 'Amount']);
    expect(result.data.rows).toEqual([
      { Date: '2026-12-01', Payee: 'Employer Ltd', Amount: '2,850.00' },
      { Date: '2026-12-02', Payee: 'Fresh Market', Amount: '-64.35' },
    ]);
  });

  it('rejects an unsupported file type with UnsupportedImportFileError', async () => {
    const file = new File(['%PNG'], 'receipt.png', { type: 'image/png' });
    const parsing = parseImportFile(file, 0);
    await expect(parsing).rejects.toBeInstanceOf(UnsupportedImportFileError);
    await expect(parsing).rejects.toThrow(/Please upload a .+ file\./);
  });

  it('parses UTF-16LE and UTF-16BE CSV files with BOMs', async () => {
    const encodeUtf16 = (text: string, endian: 'le' | 'be', withBom = true) => {
      const bomLen = withBom ? 2 : 0;
      const out = new Uint8Array(bomLen + text.length * 2);
      if (withBom) {
        out[0] = endian === 'le' ? 0xff : 0xfe;
        out[1] = endian === 'le' ? 0xfe : 0xff;
      }
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        out[bomLen + i * 2] = endian === 'le' ? code & 0xff : code >> 8;
        out[bomLen + i * 2 + 1] = endian === 'le' ? code >> 8 : code & 0xff;
      }
      return out;
    };

    const csv = 'Date,Payee,Amount\n2026-12-01,Café Müller,-12.50\n';
    for (const [endian, withBom] of [
      ['le', true],
      ['be', true],
      ['le', false],
    ] as const) {
      const file = new File([encodeUtf16(csv, endian, withBom)], 'statement.csv', {
        type: 'text/csv',
      });
      const result = await parseImportFile(file, 0);
      expect(result.data.headers).toEqual(['Date', 'Payee', 'Amount']);
      expect(result.data.rows).toEqual([
        { Date: '2026-12-01', Payee: 'Café Müller', Amount: '-12.50' },
      ]);
    }
  });
});
