import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { LabelCombobox } from './LabelCombobox';

const add = vi.hoisted(() => vi.fn());
vi.mock('@entities/label/api/label-directory', () => ({
  useAddLabel: () => ({ mutate: add, isPending: false }),
}));
vi.mock('@entities/label/api/useLabels', () => ({
  useLabels: () => ({ labels: [{ ID: 2, Name: 'Travel', Color: '#112233', UsageCount: 1 }] }),
}));

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}

      unobserve() {}

      disconnect() {}
    }
  );
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  add.mockReset();
});

it('creates a label from the search text and selects its saved ID', async () => {
  const change = vi.fn();
  add.mockImplementation((_data, options) => options.onSuccess(23));
  render(<LabelCombobox budgetId={7} value={null} onChange={change} defaultOpen />);
  const search = await screen.findByPlaceholderText('Search labels...');
  fireEvent.change(search, { target: { value: '  Work  ' } });
  await userEvent.click(await screen.findByText('Create “Work”'));
  expect(screen.getByLabelText('Name')).toHaveValue('Work');
  fireEvent.change(screen.getByLabelText('Label color'), { target: { value: '#abcdef' } });
  await userEvent.click(screen.getByRole('button', { name: 'Create' }));
  expect(add).toHaveBeenCalledWith(
    { budgetId: 7, name: 'Work', color: '#ABCDEF' },
    expect.anything()
  );
  expect(change).toHaveBeenCalledWith(23);
});

it('selects a matching name without creating a duplicate', async () => {
  const change = vi.fn();
  render(<LabelCombobox budgetId={7} value={null} onChange={change} defaultOpen />);
  await userEvent.click(await screen.findByText('Create label'));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  travel ' } });
  await userEvent.click(screen.getByRole('button', { name: 'Select' }));
  expect(add).not.toHaveBeenCalled();
  expect(change).toHaveBeenCalledWith(2);
});
