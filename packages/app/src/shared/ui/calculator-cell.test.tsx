import { act, render, screen, fireEvent } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import * as useIsMobileModule from '@shared/hooks/useIsMobile';
import { useUiStore } from '@shared/store/useUiStore';
import { asMilli } from '@shared/lib/currency/milli';
import { CalculatorCell } from './calculator-cell';

vi.mock('@shared/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(),
}));

vi.mock('@shared/lib/haptics', () => ({
  haptic: vi.fn(),
}));

describe('CalculatorCell Mobile Behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUiStore.getState().setPrivacyMaskNumbers(false);
  });

  it('should show input text while editing in mobile view even with useFormatterForDisplay', () => {
    vi.spyOn(useIsMobileModule, 'useIsMobile').mockReturnValue(true);

    const onCommit = vi.fn();
    const formatter = (val: number) => `$${val.toFixed(2)}`;

    render(
      <CalculatorCell
        value={asMilli(100_000)} // $100 stored as milliunits
        onCommit={onCommit}
        formatter={formatter}
        useFormatterForDisplay
      />
    );

    // Initial state: should show formatted value (formatter is decimal-in)
    const trigger = screen.getByText('$100.00');
    expect(trigger).toBeInTheDocument();

    fireEvent.click(trigger);

    // Editing opens the mobile sheet and seeds the trigger with the raw value
    // (no localizer in this test, so the seed is value.toString() = "100").
    // Note: Multiple elements may show "100" (trigger + mobile sheet display)

    const elements = screen.getAllByText('100');
    expect(elements.length).toBeGreaterThan(0);
    expect(screen.queryByText('$100.00')).not.toBeInTheDocument();

    // Type via the numpad buttons rendered in the sheet.
    const button7 = screen.getByText('7');
    fireEvent.click(button7);

    // Now mobileText should be "1007" (may appear in multiple places)
    const updatedElements = screen.getAllByText('1007');
    expect(updatedElements.length).toBeGreaterThan(0);
  });

  it('masks non-editing desktop display when privacy mode is enabled', () => {
    vi.spyOn(useIsMobileModule, 'useIsMobile').mockReturnValue(false);
    useUiStore.getState().setPrivacyMaskNumbers(true);

    const onCommit = vi.fn();
    const formatter = (val: number) => `$${val.toFixed(2)}`;

    render(<CalculatorCell value={asMilli(1_234_560)} onCommit={onCommit} formatter={formatter} />);

    expect(screen.getByText('$******')).toBeInTheDocument();
    expect(screen.queryByText('$1234.56')).not.toBeInTheDocument();
  });

  it('reveals value while editing on mobile even when privacy mode is enabled', () => {
    vi.spyOn(useIsMobileModule, 'useIsMobile').mockReturnValue(true);
    useUiStore.getState().setPrivacyMaskNumbers(true);

    const onCommit = vi.fn();
    const formatter = (val: number) => `$${val.toFixed(2)}`;

    render(
      <CalculatorCell
        value={asMilli(100_000)} // $100 stored as milliunits
        onCommit={onCommit}
        formatter={formatter}
        useFormatterForDisplay
      />
    );

    expect(screen.getByText('$*****')).toBeInTheDocument();
    fireEvent.click(screen.getByText('$*****'));
    expect(screen.getAllByText('100').length).toBeGreaterThan(0);
  });

  // The keypad sheet covers the lower half of the screen, so opening it on its
  // own blocks every other field of the form it sits in.
  const flushFrames = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  const sheet = () => document.querySelector('[data-calculator-sheet]');

  it('does not open the keypad on mount on mobile despite autoFocus', async () => {
    vi.spyOn(useIsMobileModule, 'useIsMobile').mockReturnValue(true);

    render(<CalculatorCell value={asMilli(0)} onCommit={vi.fn()} placeholder="0.00" autoFocus />);
    await flushFrames();
    expect(sheet()).toBeNull();

    fireEvent.click(screen.getByRole('button'));
    await flushFrames();
    expect(sheet()).not.toBeNull();
  });

  it('does not open the keypad on mount on a touch screen wider than the breakpoint', async () => {
    vi.spyOn(useIsMobileModule, 'useIsMobile').mockReturnValue(false);
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      ...originalMatchMedia(query),
      matches: query === '(pointer: coarse)',
    }));

    try {
      const onEditingChange = vi.fn();
      render(
        <CalculatorCell
          value={asMilli(0)}
          onCommit={vi.fn()}
          onEditingChange={onEditingChange}
          autoFocus
        />
      );
      await flushFrames();
      expect(sheet()).toBeNull();
      expect(onEditingChange).not.toHaveBeenCalled();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('does not open the keypad on a focus signal on mobile', async () => {
    vi.spyOn(useIsMobileModule, 'useIsMobile').mockReturnValue(true);

    const { rerender } = render(
      <CalculatorCell value={asMilli(0)} onCommit={vi.fn()} focusSignal={0} />
    );
    rerender(<CalculatorCell value={asMilli(0)} onCommit={vi.fn()} focusSignal={1} />);
    await flushFrames();
    expect(sheet()).toBeNull();
  });

  it('spans full width on wide touch screens (foldables/tablets) like the OS keyboard', async () => {
    vi.spyOn(useIsMobileModule, 'useIsMobile').mockReturnValue(true);

    render(<CalculatorCell value={asMilli(85000)} onCommit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button'));
    await flushFrames();

    const drawer = sheet();
    expect(drawer).not.toBeNull();
    expect(drawer!.className).toContain('w-full');
    expect(drawer!.className).not.toContain('sm:max-w-md');
    expect(drawer!.className).toContain('pb-[env(safe-area-inset-bottom,0px)]');
  });
});

describe('CalculatorCell commitUnchanged', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUiStore.getState().setPrivacyMaskNumbers(false);
    vi.spyOn(useIsMobileModule, 'useIsMobile').mockReturnValue(false);
  });

  const editAndSave = (text: string) => {
    fireEvent.click(screen.getByRole('button'));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: 'Enter' });
  };

  it('commits an entered value equal to the seeded one when commitUnchanged is set', () => {
    const onCommit = vi.fn();
    render(
      <CalculatorCell
        value={asMilli(0)}
        onCommit={onCommit}
        placeholder="0.00"
        zeroAsEmpty
        commitUnchanged
      />
    );

    editAndSave('0');
    expect(onCommit).toHaveBeenCalledWith(asMilli(0));
  });

  it('still skips no-op commits by default', () => {
    const onCommit = vi.fn();
    render(
      <CalculatorCell value={asMilli(0)} onCommit={onCommit} placeholder="0.00" zeroAsEmpty />
    );

    editAndSave('0');
    expect(onCommit).not.toHaveBeenCalled();
  });
});
