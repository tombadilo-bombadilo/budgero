import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { useTouchFocusGuard } from '@shared/lib/touch-focus-guard';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogTitle,
} from './alert-dialog';

import { Dialog, DialogContent, DialogTitle, DialogTrigger } from './dialog';

const sheets = vi.hoisted(() => ({ on: true }));
vi.mock('@shared/hooks/useSheetPickers', () => ({
  useSheetPickers: () => sheets.on,
  prefersSheets: () => sheets.on,
}));

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}

    unobserve() {}

    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
});

afterEach(() => {
  sheets.on = true;
});

function Guard() {
  useTouchFocusGuard();
  return null;
}

function AddAccount() {
  return (
    <Dialog>
      <Guard />
      <DialogTrigger>Add account</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogTitle>Add New Account</DialogTitle>
        {/* eslint-disable-next-line jsx-a11y/no-autofocus -- what the guard must stop */}
        <input aria-label="Account name" autoFocus />
        <button type="button">Create</button>
      </DialogContent>
    </Dialog>
  );
}

describe('Dialog on phones', () => {
  it('opens as a swipeable bottom panel without focusing a text field', async () => {
    render(<AddAccount />);
    await userEvent.click(screen.getByText('Add account'));
    const panel = await screen.findByRole('dialog', { name: 'Add New Account' });
    expect(panel).toHaveAttribute('data-variant', 'auto');
    expect(panel).toHaveAttribute('data-vaul-drawer');
    // The outer panel must not scroll the handle away when a field is revealed.
    expect(panel).toHaveClass('overflow-clip');
    // OS keyboard resizes must snap without a height/top transition that flashes the backdrop.
    expect(panel.className).not.toContain('transition-[top,height,padding]');
    expect(panel.parentElement?.className).toContain('transition-[padding-bottom]');
    expect(screen.getByLabelText('Account name')).not.toHaveFocus();
    expect(panel).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  });

  it('scrolls the form when the keyboard covers a tapped field', async () => {
    const observers = new Map<Element, () => void>();
    const OriginalObserver = globalThis.ResizeObserver;
    class TestObserver extends OriginalObserver {
      constructor(callback: ResizeObserverCallback) {
        super(callback);
        this.observe = (element) => observers.set(element, () => callback([], this));
      }
    }
    vi.stubGlobal('ResizeObserver', TestObserver);
    try {
      render(<AddAccount />);
      await userEvent.click(screen.getByText('Add account'));
      const input = await screen.findByLabelText('Account name');
      const body = input.closest<HTMLElement>('[data-sheet-body]')!;
      input.setPointerCapture = vi.fn(); // jsdom lacks pointer capture used by Vaul.
      await userEvent.click(input);
      vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 20, 360, 300));
      vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(16, 400, 328, 44));
      observers.get(body)?.();
      expect(body.scrollTop).toBe(136);
      expect(input).toHaveFocus();
    } finally {
      vi.stubGlobal('ResizeObserver', OriginalObserver);
    }
  });

  it('closes on Escape', async () => {
    render(<AddAccount />);
    await userEvent.click(screen.getByText('Add account'));
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('stays a centred dialog on wide screens', async () => {
    sheets.on = false;
    render(<AddAccount />);
    await userEvent.click(screen.getByText('Add account'));
    const dialog = await screen.findByRole('dialog', { name: 'Add New Account' });
    expect(dialog).toHaveAttribute('data-slot', 'dialog-content');
    expect(dialog).not.toHaveAttribute('data-vaul-drawer');
  });
});

describe('AlertDialog on phones', () => {
  it('sits at the bottom with the panel grab bar', async () => {
    render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>Delete?</AlertDialogTitle>
          <AlertDialogAction>Delete</AlertDialogAction>
        </AlertDialogContent>
      </AlertDialog>
    );
    const panel = await screen.findByRole('alertdialog', { name: 'Delete?' });
    expect(panel.className).toContain('bottom-0');
    expect(panel.className).toContain('rounded-t-lg');
  });
});
