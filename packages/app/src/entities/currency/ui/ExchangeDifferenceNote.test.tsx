import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '@shared/store/useUiStore';
import { ExchangeDifferenceNote } from './ExchangeDifferenceNote';

const mocks = vi.hoisted(() => ({ rates: {} as Record<string, number | null> }));

vi.mock('../lib/currency-utils', async (original) => ({
  ...(await original<typeof import('../lib/currency-utils')>()),
  getExchangeRate: (from: string, to: string) =>
    Promise.resolve(from === to ? 1 : (mocks.rates[`${from}>${to}`] ?? null)),
}));

function renderNote(props: Partial<React.ComponentProps<typeof ExchangeDifferenceNote>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ExchangeDifferenceNote
        sentAmount={25_000}
        receivedAmount={10_000}
        sourceCurrency="USD"
        destinationCurrency="EUR"
        {...props}
      />
    </QueryClientProvider>
  );
}

describe('ExchangeDifferenceNote', () => {
  beforeEach(() => {
    mocks.rates = { 'EUR>USD': 1.0843, 'RSD>USD': 0.0095 };
    useUiStore.setState({
      selectedBudget: {
        ID: 1,
        SpaceID: 'space-a',
        Name: 'A',
        DisplayCurrency: 'USD',
        BadgeIcon: '',
        NumberFormat: '$1,096.56',
        RtaMode: 'cumulative',
      },
    });
  });

  it('tells what the exchange costs at today’s rate, in the budget currency', async () => {
    renderNote({ readyToAssign: 'changes' });
    const note = await screen.findByTestId('exchange-difference-note');
    expect(note).toHaveTextContent(
      'You send 25.00 USD. You receive 10.00 EUR, worth 10.84 USD today.'
    );
    expect(screen.getByTestId('exchange-difference-amount')).toHaveTextContent(
      'Exchange loss: 14.16 USD'
    );
    expect(note).toHaveTextContent('Ready to Assign goes down by this amount.');
  });

  it('calls a better-than-market exchange a gain and leaves Ready to Assign out off budget', async () => {
    renderNote({
      sentAmount: 100_000,
      receivedAmount: 110_000,
      sourceCurrency: 'EUR',
      destinationCurrency: 'USD',
    });
    const note = await screen.findByTestId('exchange-difference-note');
    expect(note).toHaveTextContent(
      'You send 100.00 EUR, worth 108.43 USD today. You receive 110.00 USD.'
    );
    expect(note).toHaveTextContent('Exchange gain: 1.57 USD');
    expect(note).not.toHaveTextContent('Ready to Assign');
  });

  it('values both sides when neither account uses the budget currency', async () => {
    renderNote({
      sentAmount: 100_000,
      receivedAmount: 11_000_000,
      sourceCurrency: 'EUR',
      destinationCurrency: 'RSD',
    });
    const note = await screen.findByTestId('exchange-difference-note');
    expect(note).toHaveTextContent(
      'You send 100.00 EUR, worth 108.43 USD today. You receive 11,000.00 RSD, worth 104.50 USD today.'
    );
    expect(note).toHaveTextContent('Exchange loss: 3.93 USD');
  });

  it('says nothing when both sides are worth the same, or a rate is missing', async () => {
    const same = renderNote({ receivedAmount: 23_056 });
    await waitFor(() => expect(screen.queryByTestId('exchange-difference-note')).toBeNull());
    same.unmount();

    mocks.rates = {};
    renderNote();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId('exchange-difference-note')).toBeNull();
  });

  it('says where an existing transfer is counted', async () => {
    renderNote({ readyToAssign: 'counts' });
    expect(await screen.findByTestId('exchange-difference-note')).toHaveTextContent(
      'Ready to Assign counts this loss under "Currency rate changes".'
    );
  });

  it('opens the explanation with the numbers of this transfer', async () => {
    const user = userEvent.setup();
    renderNote();
    await screen.findByTestId('exchange-difference-note');
    await user.click(screen.getByRole('button', { name: 'How this works' }));
    const example = await screen.findByTestId('exchange-difference-example');
    expect(example).toHaveTextContent('You send25.00 USD');
    expect(example).toHaveTextContent('You receive10.00 EUR');
    expect(example).toHaveTextContent('Worth today10.84 USD');
    expect(example).toHaveTextContent('Exchange loss14.16 USD');
    expect(screen.getByRole('link', { name: /read more in the docs/i })).toHaveAttribute(
      'href',
      'https://budgero.app/docs/multi-currency#exchange-gains-and-losses'
    );
  });
});
