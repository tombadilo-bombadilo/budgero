import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { PreviewStep } from './PreviewStep';
import { DEFAULT_IMPORT_CONFIG, type PreviewRow } from '../../model/types';

vi.mock('@features/category-management/ui/SearchableCategorySelect', () => ({
  SearchableCategorySelect: (p: {
    selectedCategoryId: number | null;
    placeholder: string;
    onCategorySelect: (id: number) => void;
  }) => (
    <button type="button" onClick={() => p.onCategorySelect(8)}>
      {p.selectedCategoryId ? `category ${p.selectedCategoryId}` : p.placeholder}
    </button>
  ),
}));

afterEach(cleanup);
const makeRow = (index: number): PreviewRow => ({
  input: {
    index,
    valid: true,
    budgetId: 1,
    accountId: 1,
    currency: 'USD',
    date: '2026-09-01',
    inflow: 0,
    outflow: 10000,
    payee: 'Coffee',
    memo: `Purchase ${index}`,
    fileRowKey: `row-${index}`,
    operationId: `op-${index}`,
  },
  original: {},
  parsed: { account: 'Checking' },
  errors: [],
  duplicate: { index, status: 'new', candidates: [], reason: '' },
});
function props(rows: PreviewRow[]) {
  return {
    previewData: rows,
    previewTotalCount: rows.length,
    previewImportableCount: rows.length,
    previewSkippedCount: 0,
    columnMapping: {},
    importConfig: DEFAULT_IMPORT_CONFIG,
    hasBudgetSelected: true,
    onBack: vi.fn(),
    onStartImport: vi.fn(),
    onDecision: vi.fn(),
    onResolveAll: vi.fn(),
    onCategoryChange: vi.fn(),
  };
}
describe('import review', () => {
  it('blocks unresolved rows beyond 500 and exposes them through the review filter', () => {
    const rows = Array.from({ length: 550 }, (_, i) => makeRow(i));
    rows[549].duplicate.status = 'needs-review';
    const callbacks = props(rows);
    render(<PreviewStep {...callbacks} />);
    expect(screen.getByRole('button', { name: 'Import 549 transactions' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Needs review (1)' }));
    expect(screen.getByText('Purchase 549')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Skip$/ }));
    expect(callbacks.onDecision).toHaveBeenCalledWith(549, 'skip');
    fireEvent.click(screen.getByRole('button', { name: 'Import all unresolved as new' }));
    expect(callbacks.onResolveAll).toHaveBeenCalledWith('import');
  });
  it('shows nothing new for confirmed repeats and allows an explicit override', () => {
    const row = makeRow(0);
    row.duplicate.status = 'already-imported';
    row.decision = 'skip';
    const callbacks = props([row]);
    render(<PreviewStep {...callbacks} />);
    expect(screen.getByText('Nothing new to import.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import anyway' }));
    expect(callbacks.onDecision).toHaveBeenCalledWith(0, 'import');
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(callbacks.onStartImport).toHaveBeenCalledOnce();
  });
  it('offers Match for a candidate and labels a match-only run', () => {
    const row = makeRow(0);
    row.duplicate = {
      index: 0,
      status: 'needs-review',
      reason: 'Similar amount and date in this account',
      candidates: [
        { id: 7, date: '2026-08-30', inflow: 0, outflow: 10000, payee: 'Coffee', memo: '' },
      ],
    };
    const unresolved = props([row]);
    render(<PreviewStep {...unresolved} />);
    fireEvent.click(screen.getByRole('button', { name: /^Match$/ }));
    expect(unresolved.onDecision).toHaveBeenCalledWith(0, 'match');
    fireEvent.click(screen.getByRole('button', { name: 'Match all unresolved' }));
    expect(unresolved.onResolveAll).toHaveBeenCalledWith('match');
    cleanup();

    const decided = props([{ ...row, decision: 'match' }]);
    render(<PreviewStep {...decided} />);
    expect(screen.getByText(/0 to import · 1 matched/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Match 1 transaction' }));
    expect(decided.onStartImport).toHaveBeenCalledOnce();
  });
  it('says why rows of a skipped account are not imported', () => {
    const row = makeRow(0);
    row.input.valid = false;
    row.accountSkipped = true;
    row.duplicate = { index: 0, status: 'invalid', candidates: [], reason: 'x' };
    render(<PreviewStep {...props([row])} />);
    expect(screen.getByText(/its account is set to “Don’t import”/)).toBeInTheDocument();
  });
  it('says which rows are imported as transfers', () => {
    const paired = makeRow(0);
    paired.transfer = { counterpartAccountId: 2, counterpartName: 'Savings', partnerIndex: 4 };
    const incoming = makeRow(1);
    incoming.input.inflow = 10000;
    incoming.input.outflow = 0;
    incoming.transfer = { counterpartAccountId: 3, counterpartName: 'Card' };
    render(<PreviewStep {...props([paired, incoming])} />);
    const notes = screen.getAllByTestId('import-transfer').map((n) => n.textContent);
    expect(notes).toEqual(['Transfer to Savings · with row 5', 'Transfer from Card']);
  });

  it('says when the other account already has the transfer', () => {
    const row = makeRow(0);
    row.otherSideExists = { counterpartName: 'Savings', transactionId: 900 };
    render(<PreviewStep {...props([row])} />);
    expect(screen.getByTestId('import-transfer-exists')).toHaveTextContent(
      'Savings already has the other side, so this is imported as a regular transaction'
    );
  });
  it('shows a status chip per row and pill filters with pressed state and counts', () => {
    const rows = [makeRow(0), makeRow(1), makeRow(2)];
    rows[1].duplicate.status = 'already-imported';
    rows[1].decision = 'skip';
    rows[2].duplicate.status = 'needs-review';
    const { container } = render(<PreviewStep {...props(rows)} />);
    const chips = container.querySelectorAll('tbody [data-status]');
    expect([...chips].map((c) => c.getAttribute('data-status'))).toEqual([
      'new',
      'already-imported',
      'needs-review',
    ]);
    expect(chips[1]).toHaveTextContent('Already imported');
    const all = screen.getByRole('button', { name: 'All (3)' });
    const invalid = screen.getByRole('button', { name: 'Invalid/skipped (0)' });
    expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(invalid).toHaveAttribute('aria-pressed', 'false');
    expect(invalid.className).toContain('opacity-50');
    fireEvent.click(screen.getByRole('button', { name: 'Already imported (1)' }));
    expect(screen.getByRole('button', { name: 'Already imported (1)' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(all).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText('Purchase 0')).not.toBeInTheDocument();
    expect(screen.getByText('Purchase 1')).toBeInTheDocument();
  });

  it('marks suggested categories and lets the user change or remove them', () => {
    const row = makeRow(0);
    row.category = { source: 'history', suggestedId: 7, categoryId: 7 };
    const shown = props([row]);
    const { rerender } = render(<PreviewStep {...shown} />);
    expect(screen.getByText('Suggested from past transactions')).toBeInTheDocument();
    expect(screen.getByText(/1 row has a category suggested/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'category 7' }));
    expect(shown.onCategoryChange).toHaveBeenCalledWith(0, 8);
    fireEvent.click(screen.getByRole('button', { name: 'Remove category from row 1' }));
    expect(shown.onCategoryChange).toHaveBeenCalledWith(0, null);

    const removed = { ...row, category: { ...row.category, categoryId: null } };
    rerender(<PreviewStep {...props([removed])} />);
    expect(screen.getByRole('button', { name: 'Uncategorized' })).toBeInTheDocument();
    expect(screen.queryByText('Suggested from past transactions')).not.toBeInTheDocument();

    // A skipped or matched row gets no category.
    rerender(<PreviewStep {...props([{ ...row, decision: 'skip' }])} />);
    expect(screen.queryByTestId('import-suggested-category')).not.toBeInTheDocument();
  });

  it('names the rule that will set the category', () => {
    const row = makeRow(0);
    row.category = { source: 'rule', ruleName: 'Lunch', categoryName: 'Food' };
    render(<PreviewStep {...props([row])} />);
    expect(screen.getByTestId('import-rule-category')).toHaveTextContent(
      'Food, set by your rule “Lunch”'
    );
  });

  it('says that matches keep their cleared state when marking as cleared is off', () => {
    const row = { ...makeRow(0), decision: 'match' as const };
    row.duplicate = {
      index: 0,
      status: 'needs-review',
      reason: '',
      candidates: [{ id: 7, date: '2026-08-30', inflow: 0, outflow: 10000, payee: '', memo: '' }],
    };
    const { rerender } = render(<PreviewStep {...props([row])} />);
    expect(screen.getByText(/mark it cleared/)).toBeInTheDocument();
    rerender(<PreviewStep {...props([row])} markCleared={false} />);
    expect(screen.getByText(/as it is, cleared or not/)).toBeInTheDocument();
    expect(screen.queryByText(/mark it cleared/)).not.toBeInTheDocument();
  });
});
