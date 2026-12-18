import { render, screen, waitFor } from '@testing-library/react';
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

  it('fills the sheet width even when the picker pins its popover width', async () => {
    render(
      <Popover>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent sheet="list" sheetTitle="Category" className="!w-[280px] !min-w-[280px]">
          <p>Body</p>
        </PopoverContent>
      </Popover>
    );
    await userEvent.click(screen.getByText('Open'));
    const body = (await screen.findByText('Body')).closest('[data-sheet-body]');
    expect(body).toHaveClass('!w-full', '!min-w-0');
    expect(body).not.toHaveClass('!w-[280px]');
    expect(body).not.toHaveClass('!min-w-[280px]');
  });

  it('does not focus a text field in other sheets either (no keyboard until tapped)', async () => {
    render(
      <Popover>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent sheetTitle="Rename">
          <input aria-label="Name" />
          <button type="button">Save</button>
        </PopoverContent>
      </Popover>
    );
    await userEvent.click(screen.getByText('Open'));
    await screen.findByRole('dialog', { name: 'Rename' });
    expect(screen.getByLabelText('Name')).not.toHaveFocus();
    expect(screen.getByRole('dialog', { name: 'Rename' })).toHaveFocus();
  });

  it('looks like the number pad: grab bar, no close button, closes on Escape', async () => {
    render(<Picker sheet="list" />);
    await userEvent.click(screen.getByText('Open'));
    const sheet = await screen.findByRole('dialog', { name: 'Payee' });
    expect(sheet).toHaveAttribute('data-vaul-drawer');
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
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
