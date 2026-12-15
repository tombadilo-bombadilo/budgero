import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { Command, CommandInput, CommandItem, CommandList } from './command';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

const sheets = vi.hoisted(() => ({ on: true }));
vi.mock('@shared/hooks/useSheetPickers', () => ({ useSheetPickers: () => sheets.on }));

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}

    unobserve() {}

    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  sheets.on = true;
});

function Picker({ sheet }: { sheet?: 'list' | 'auto' | false }) {
  return (
    <Popover>
      <PopoverTrigger>Open</PopoverTrigger>
      <PopoverContent sheet={sheet} sheetTitle="Payee">
        <Command>
          <CommandInput placeholder="Search" />
          <CommandList>
            <CommandItem>Bakery</CommandItem>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

describe('PopoverContent on phones', () => {
  it('opens a list as a titled bottom sheet without focusing the search box', async () => {
    render(<Picker sheet="list" />);
    await userEvent.click(screen.getByText('Open'));
    const sheet = await screen.findByRole('dialog', { name: 'Payee' });
    expect(sheet).toHaveAttribute('data-slot', 'bottom-sheet');
    expect(screen.getByPlaceholderText('Search')).not.toHaveFocus();
    expect(sheet).toHaveFocus();
  });

  it('focuses the first field of other sheets, as a popover does', async () => {
    render(<Picker />);
    await userEvent.click(screen.getByText('Open'));
    await screen.findByRole('dialog', { name: 'Payee' });
    expect(screen.getByPlaceholderText('Search')).toHaveFocus();
  });

  it('closes from its close button', async () => {
    render(<Picker sheet="list" />);
    await userEvent.click(screen.getByText('Open'));
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stays a popover when asked to', async () => {
    render(<Picker sheet={false} />);
    await userEvent.click(screen.getByText('Open'));
    expect(document.querySelector('[data-slot=bottom-sheet]')).toBeNull();
    expect(document.querySelector('[data-slot=popover-content]')).not.toBeNull();
  });

  it('is a popover on wide screens', async () => {
    sheets.on = false;
    render(<Picker sheet="list" />);
    await userEvent.click(screen.getByText('Open'));
    expect(document.querySelector('[data-slot=bottom-sheet]')).toBeNull();
    expect(document.querySelector('[data-slot=popover-content]')).not.toBeNull();
  });
});
