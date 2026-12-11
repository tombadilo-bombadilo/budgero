import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SavedSearchesBar } from './SavedSearchesBar';

const synced = vi.hoisted(() => ({
  value: undefined as Record<string, unknown> | undefined,
  merges: [] as unknown[],
}));

vi.mock('@shared/lib/synced-state', () => ({
  budgetScope: (id: number) => `budget:${id}`,
  useSyncedState: () => ({
    value: synced.value,
    loaded: true,
    available: true,
    canWrite: true,
    set: vi.fn(),
    merge: async (patch: unknown) => {
      synced.merges.push(patch);
      return true;
    },
  }),
}));

beforeEach(() => {
  synced.value = undefined;
  synced.merges = [];
});

describe('SavedSearchesBar', () => {
  it('shows nothing without saved searches or a search', () => {
    const { container } = render(
      <SavedSearchesBar budgetId={1} searchQuery="" onApply={vi.fn()} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('saves the current search under a name', async () => {
    const user = userEvent.setup();
    render(<SavedSearchesBar budgetId={1} searchQuery="is:uncleared  coffee" onApply={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /save search/i }));
    const name = screen.getByLabelText(/^name$/i);
    expect(name).toHaveValue('is:uncleared coffee');
    await user.clear(name);
    await user.type(name, 'Coffee to check');
    await user.click(screen.getByRole('button', { name: /^save$/i }));
    expect(synced.merges).toHaveLength(1);
    const [entry] = Object.values((synced.merges[0] as { set: Record<string, unknown> }).set);
    expect(entry).toEqual(
      expect.objectContaining({ name: 'Coffee to check', query: 'is:uncleared  coffee' })
    );
  });

  it('runs a saved search, marks it while it is in the box and clears it on a second tap', async () => {
    const user = userEvent.setup();
    synced.value = { s1: { name: 'Rent', query: 'category:Rent', createdAt: 1 } };
    const onApply = vi.fn();
    const { rerender } = render(<SavedSearchesBar budgetId={1} searchQuery="" onApply={onApply} />);
    await user.click(screen.getByRole('button', { name: 'Rent' }));
    expect(onApply).toHaveBeenLastCalledWith('category:Rent');

    rerender(<SavedSearchesBar budgetId={1} searchQuery=" category:Rent " onApply={onApply} />);
    const chip = screen.getByRole('button', { name: 'Rent' });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    // Already saved: no second save button.
    expect(screen.queryByRole('button', { name: /save search/i })).not.toBeInTheDocument();
    await user.click(chip);
    expect(onApply).toHaveBeenLastCalledWith('');
  });

  it('deletes a saved search from its menu', async () => {
    const user = userEvent.setup();
    synced.value = { s1: { name: 'Rent', query: 'category:Rent', createdAt: 1 } };
    render(<SavedSearchesBar budgetId={1} searchQuery="" onApply={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /options for rent/i }));
    await user.click(await screen.findByRole('menuitem', { name: /delete/i }));
    expect(synced.merges).toEqual([{ remove: ['s1'] }]);
  });
});
