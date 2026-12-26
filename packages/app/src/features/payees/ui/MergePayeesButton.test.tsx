import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PayeeListItem } from '@budgero/core/browser';
import { MergePayeesButton } from './MergePayeesButton';

const mock = vi.hoisted(() => ({ merge: vi.fn(), toastError: vi.fn() }));
vi.mock('@shared/lib/errors', () => ({ toastError: mock.toastError }));
vi.mock('@entities/payee/api/payee-directory', () => ({
  useMergePayees: () => ({ mutateAsync: mock.merge, isPending: false }),
}));

const payee = (Name: string, UsageCount = 1): PayeeListItem => ({
  Name,
  UsageCount,
  Source: 'both',
});
const PAYEES = [payee('Lidl 1', 3), payee('Lidl 2'), payee('Lidl w'), payee('Market')];

function renderButton(selected: PayeeListItem[]) {
  const onMerged = vi.fn();
  render(
    <MergePayeesButton budgetId={7} selected={selected} payees={PAYEES} onMerged={onMerged} />
  );
  return onMerged;
}

describe('MergePayeesButton', () => {
  beforeEach(() => {
    mock.merge.mockReset().mockResolvedValue(undefined);
    mock.toastError.mockReset();
  });

  it('needs at least two payees', () => {
    renderButton(PAYEES.slice(0, 1));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('merges the selected payees into the name the user types', async () => {
    const onMerged = renderButton(PAYEES.slice(0, 3));
    await userEvent.click(screen.getByRole('button', { name: 'Merge 3 payees' }));
    const dialog = within(await screen.findByRole('dialog'));
    const name = dialog.getByRole('textbox', { name: 'New payee name' });
    expect(name).toHaveValue('Lidl 1');

    await userEvent.clear(name);
    expect(dialog.getByRole('button', { name: 'Merge' })).toBeDisabled();
    await userEvent.type(name, ' Lidl {Enter}');

    expect(mock.merge).toHaveBeenCalledWith(
      expect.objectContaining({
        budgetId: 7,
        merges: [{ names: ['Lidl 1', 'Lidl 2', 'Lidl w'], into: 'Lidl' }],
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onMerged).toHaveBeenCalledOnce();
  });

  it('says when the new name is a payee that was not selected', async () => {
    renderButton(PAYEES.slice(0, 2));
    await userEvent.click(screen.getByRole('button', { name: 'Merge 2 payees' }));
    const name = await screen.findByRole('textbox', { name: 'New payee name' });
    await userEvent.clear(name);
    await userEvent.type(name, 'market');
    expect(screen.getByText(/“Market” already exists/)).toBeInTheDocument();
  });

  it('stays open and keeps the selection when the merge fails', async () => {
    mock.merge.mockRejectedValue(new Error('nope'));
    const onMerged = renderButton(PAYEES.slice(0, 2));
    await userEvent.click(screen.getByRole('button', { name: 'Merge 2 payees' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Merge' }));
    expect(mock.toastError).toHaveBeenCalledOnce();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onMerged).not.toHaveBeenCalled();
  });
});
