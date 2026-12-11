import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { CurrencyConversionNotice } from './CurrencyConversionNotice';

vi.mock('@shared/hooks/useIsMobile', () => ({ useIsMobile: () => false }));
// The note looks up market rates (its own tests cover that); here only its inputs matter.
vi.mock('@entities/currency/ui/ExchangeDifferenceNote', () => ({
  ExchangeDifferenceNote: (props: {
    sentAmount: number;
    receivedAmount: number;
    sourceCurrency: string;
    destinationCurrency: string;
    readyToAssign?: string;
  }) => (
    <div data-testid="exchange-difference-note">
      {`${props.sentAmount} ${props.sourceCurrency} > ${props.receivedAmount} ${props.destinationCurrency}${props.readyToAssign ? ` rta:${props.readyToAssign}` : ''}`}
    </div>
  ),
}));

describe('CurrencyConversionNotice', () => {
  it('shows the optional received amount and can restore the suggested conversion', async () => {
    const onReceivedAmountChange = vi.fn();
    render(
      <CurrencyConversionNotice
        amount={1_000_000}
        convertedAmount={910_000}
        isLoadingRate={false}
        fromCurrency="USD"
        toCurrency="EUR"
        canUseCurrencyApi
        exchangeRate={0.91}
        receivedAmount={900_000}
        onReceivedAmountChange={onReceivedAmountChange}
        onEditingChange={vi.fn()}
        localizer={new Intl.NumberFormat('en-US')}
      />
    );

    expect(screen.getByText('Received amount (EUR)')).toBeInTheDocument();
    expect(screen.getByTestId('transfer-received-amount')).toBeInTheDocument();
    expect(screen.getByText(/implied exchange rate/i)).toBeInTheDocument();
    // A typed received amount: what the exchange costs is shown before saving.
    expect(screen.getByTestId('exchange-difference-note')).toHaveTextContent(
      /^1000000 USD > 900000 EUR$/
    );

    await userEvent.click(screen.getByRole('button', { name: 'Use suggested' }));
    expect(onReceivedAmountChange).toHaveBeenCalledWith(null);
  });

  it('has no exchange difference to show while the suggested amount is used', () => {
    render(
      <CurrencyConversionNotice
        amount={1_000_000}
        convertedAmount={910_000}
        isLoadingRate={false}
        fromCurrency="USD"
        toCurrency="EUR"
        canUseCurrencyApi
        exchangeRate={0.91}
        receivedAmount={null}
        onReceivedAmountChange={vi.fn()}
        onEditingChange={vi.fn()}
        localizer={new Intl.NumberFormat('en-US')}
        affectsReadyToAssign
      />
    );
    expect(screen.queryByTestId('exchange-difference-note')).toBeNull();
  });

  it('labels the amount as the budget amount for a foreign-currency transaction', () => {
    render(
      <CurrencyConversionNotice
        mode="budget"
        amount={100_000}
        convertedAmount={150_000}
        isLoadingRate={false}
        fromCurrency="EUR"
        toCurrency="USD"
        canUseCurrencyApi
        exchangeRate={1.5}
        receivedAmount={150_000}
        onReceivedAmountChange={vi.fn()}
        onEditingChange={vi.fn()}
        localizer={new Intl.NumberFormat('en-US')}
      />
    );

    expect(screen.getByText('Amount in budget (USD)')).toBeInTheDocument();
    expect(screen.getByTestId('budget-converted-amount')).toBeInTheDocument();
    expect(
      screen.getByText('The implied exchange rate will be saved with this transaction.')
    ).toBeInTheDocument();
  });
});
