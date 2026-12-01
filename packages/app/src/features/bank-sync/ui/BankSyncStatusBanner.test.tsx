import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { BankSyncStatusBanner } from './BankSyncStatusBanner';
import { useBankSyncProgressStore } from '../model/bank-sync-progress-store';

describe('BankSyncStatusBanner', () => {
  beforeEach(() => {
    useBankSyncProgressStore.getState().dismiss();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders nothing when idle', () => {
    const { container } = render(<BankSyncStatusBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows running progress', () => {
    render(<BankSyncStatusBanner />);
    act(() => {
      useBankSyncProgressStore.getState().applyEvent({
        phase: 'importing',
        current: 2,
        total: 5,
        accountName: 'Cont Tinel',
        trigger: 'manual',
      });
    });
    expect(screen.getByTestId('bank-sync-status-banner')).toHaveTextContent('Cont Tinel');
    expect(screen.getByTestId('bank-sync-status-banner')).toHaveTextContent('2/5');
  });

  it('shows success and auto-dismisses', () => {
    render(<BankSyncStatusBanner />);
    act(() => {
      useBankSyncProgressStore.getState().finish({ imported: 3, reviews: 0, errors: [] });
    });
    expect(screen.getByTestId('bank-sync-status-banner')).toHaveTextContent(/Imported 3/);
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(useBankSyncProgressStore.getState().status).toBe('idle');
  });

  it('shows failure message', () => {
    render(<BankSyncStatusBanner />);
    act(() => {
      useBankSyncProgressStore.getState().fail('Network down');
    });
    expect(screen.getByTestId('bank-sync-status-banner')).toHaveTextContent('Network down');
  });
});
