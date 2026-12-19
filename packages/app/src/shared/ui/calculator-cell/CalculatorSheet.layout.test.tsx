import { render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '@shared/store/useUiStore';
import { CalculatorSheet } from './CalculatorSheet';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}

      unobserve() {}

      disconnect() {}
    }
  );
});

afterEach(() => useUiStore.setState({ keypadLayout: 'calculator' }));

function digitsInOrder() {
  render(
    <CalculatorSheet
      fieldRef={createRef<HTMLDivElement>()}
      open
      onOpenChange={() => {}}
      mobileText=""
      setMobileText={() => {}}
      setInputText={() => {}}
      mobileError={null}
      setMobileError={() => {}}
      hasError={false}
      evaluatedValue={null}
      formatter={String}
      decimalSep="."
      onCommit={() => {}}
      onClose={() => {}}
    />
  );
  return [...document.querySelectorAll('[data-key-type=number]')]
    .map((key) => key.textContent)
    .filter((label) => /^[1-9]$/.test(label ?? ''))
    .join('');
}

describe('CalculatorSheet layout', () => {
  it('puts 7 8 9 on top by default, like a calculator', () => {
    expect(digitsInOrder()).toBe('789456123');
  });

  it('puts 1 2 3 on top with the phone layout', () => {
    useUiStore.setState({ keypadLayout: 'phone' });
    expect(digitsInOrder()).toBe('123456789');
  });
});
