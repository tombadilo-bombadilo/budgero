import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select';

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
});

afterEach(() => vi.useRealTimers());

function Form() {
  return (
    <>
      <input aria-label="Note" />
      <Select defaultValue="monthly">
        <SelectTrigger aria-label="Cadence">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="weekly">Weekly</SelectItem>
          <SelectItem value="monthly">Monthly</SelectItem>
        </SelectContent>
      </Select>
    </>
  );
}

function tap(el: HTMLElement) {
  fireEvent.pointerDown(el, { pointerType: 'touch', button: 0 });
  fireEvent.pointerUp(el, { pointerType: 'touch', button: 0 });
  fireEvent.click(el);
}

describe('SelectTrigger on touch', () => {
  it('with the keyboard open, closes it first and opens once the page has settled', () => {
    vi.useFakeTimers();
    render(<Form />);
    const note = screen.getByLabelText('Note');
    note.focus();
    tap(screen.getByLabelText('Cadence'));
    expect(note).not.toHaveFocus();
    expect(screen.queryByRole('listbox')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('opens at once when no text field is focused', () => {
    render(<Form />);
    tap(screen.getByLabelText('Cadence'));
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });
});
