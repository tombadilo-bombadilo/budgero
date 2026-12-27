import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PayeeListItem } from '@budgero/core/browser';
import { PayeeCleanupCard } from './PayeeCleanupCard';

const mock = vi.hoisted(() => ({ merge: vi.fn() }));
vi.mock('@entities/payee/api/payee-directory', () => ({
  useMergePayees: () => ({ mutateAsync: mock.merge, isPending: false }),
}));

const payee = (Name: string, UsageCount = 1): PayeeListItem => ({
  Name,
  UsageCount,
  Source: 'both',
});
const PAYEES = [
  payee('Spotify *123456', 3),
  payee('Spotify *789012', 2),
  payee('toystore.co'),
  payee('www.toystore.com'),
  payee('Music'),
];

async function openReview(payees = PAYEES) {
  render(<PayeeCleanupCard budgetId={7} payees={payees} />);
  await userEvent.click(screen.getByRole('button', { name: 'Review and merge' }));
  return within(await screen.findByRole('dialog'));
}

describe('PayeeCleanupCard', () => {
  beforeEach(() => mock.merge.mockReset().mockResolvedValue(undefined));

  it('is hidden when every payee is its own', () => {
    const { container } = render(
      <PayeeCleanupCard budgetId={7} payees={[payee('A'), payee('B')]} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('merges only ticked groups, with the edited name and without excluded names', async () => {
    const dialog = await openReview();
    expect(dialog.getByRole('button', { name: 'Merge 0 groups' })).toBeDisabled();

    await userEvent.click(dialog.getByRole('checkbox', { name: 'Merge into Spotify' }));
    const name = dialog.getByRole('textbox', { name: 'New name for Spotify *123456' });
    await userEvent.clear(name);
    await userEvent.type(name, 'Spotify Family');
    await userEvent.click(dialog.getByRole('checkbox', { name: /Spotify \*789012/ }));
    await userEvent.click(dialog.getByRole('button', { name: 'Merge 1 group' }));

    expect(mock.merge).toHaveBeenCalledWith(
      expect.objectContaining({
        budgetId: 7,
        merges: [{ names: ['Spotify *123456'], into: 'Spotify Family' }],
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('selects all groups at once', async () => {
    const dialog = await openReview();
    await userEvent.click(dialog.getByRole('checkbox', { name: 'Select all' }));
    expect(dialog.getByRole('button', { name: 'Merge 2 groups' })).toBeEnabled();
  });

  it('says when the new name is another payee', async () => {
    const dialog = await openReview();
    const name = dialog.getByRole('textbox', { name: 'New name for Spotify *123456' });
    await userEvent.clear(name);
    await userEvent.type(name, 'music');
    expect(dialog.getByText('“Music” already exists. These will be merged into it.')).toBeVisible();
  });
});
