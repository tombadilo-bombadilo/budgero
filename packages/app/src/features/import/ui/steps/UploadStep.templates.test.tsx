import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import { UploadStep } from './UploadStep';

const PUBLIC_DIR = path.resolve(__dirname, '../../../../../public');

describe('UploadStep import templates', () => {
  it('offers the CSV template as a download that ships with the app', () => {
    render(
      <UploadStep
        fileInputRef={createRef<HTMLInputElement>()}
        onFileChange={() => {}}
        error={null}
        hasBudgetSelected
      />
    );
    const csv = screen.getByRole('link', { name: 'CSV template' });
    expect(csv).toHaveAttribute('download');
    const href = csv.getAttribute('href') ?? '';
    expect(href).toBe('/templates/budgero-import-template.csv');
    expect(existsSync(path.join(PUBLIC_DIR, href))).toBe(true);
    // Budgero cannot import .xlsx, so it must not offer one.
    expect(screen.queryByRole('link', { name: /xlsx/i })).toBeNull();
    expect(
      readFileSync(path.join(PUBLIC_DIR, 'templates/budgero-import-template.csv'), 'utf8').trim()
    ).toBe('Date,Payee,Amount,Memo,Category,Account');
  });
});
