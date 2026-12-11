import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { TrendingDown, TrendingUp } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { isCryptoCurrency, scaledToDecimal } from '@budgero/core/browser';
import { formatNativeAmount } from '../lib/currency-utils';
import { isNotableExchangeDifference } from '../lib/exchange-difference';
import { useExchangeDifference } from '../api/useExchangeDifference';
import { ExchangeDifferenceExplainer } from './ExchangeDifferenceExplainer';

interface ExchangeDifferenceNoteProps {
  /** Amount leaving the sending account, in its currency (stored units). */
  sentAmount: number | null | undefined;
  /** Amount arriving in the receiving account, in its currency (stored units). */
  receivedAmount: number | null | undefined;
  sourceCurrency: string | null | undefined;
  destinationCurrency: string | null | undefined;
  /**
   * Both accounts are in the budget, so the difference is part of Ready to
   * Assign: 'changes' for a transfer that is about to be saved, 'counts' for
   * one that already exists.
   */
  readyToAssign?: 'changes' | 'counts';
  className?: string;
}

/**
 * One short note under the two amounts of a transfer between currencies:
 * what the exchange costs (or gives) at today's market rate, before the user
 * saves it. Renders nothing when the two sides are worth the same.
 */
export function ExchangeDifferenceNote({
  sentAmount,
  receivedAmount,
  sourceCurrency,
  destinationCurrency,
  readyToAssign,
  className,
}: ExchangeDifferenceNoteProps) {
  const { t, i18n } = useLingui();
  const [explain, setExplain] = useState(false);
  const { result, budgetCurrency } = useExchangeDifference({
    sentAmount,
    receivedAmount,
    sourceCurrency,
    destinationCurrency,
  });
  if (!isNotableExchangeDifference(result) || !budgetCurrency) return null;
  if (!sourceCurrency || !destinationCurrency) return null;

  // Numbers in the app language's format (10,84 in German), crypto keeps its decimals.
  const money = (amount: number, currency: string) =>
    `${
      isCryptoCurrency(currency)
        ? formatNativeAmount(amount, currency)
        : i18n.number(scaledToDecimal(amount, currency), {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })
    } ${currency}`;
  const isLoss = result.difference < 0;
  const sent = money(sentAmount ?? 0, sourceCurrency);
  const received = money(receivedAmount ?? 0, destinationCurrency);
  const sentValue = money(result.sentValue, budgetCurrency);
  const receivedValue = money(result.receivedValue, budgetCurrency);
  const difference = money(Math.abs(result.difference), budgetCurrency);
  const sourceIsBudget = sourceCurrency === budgetCurrency;
  const destinationIsBudget = destinationCurrency === budgetCurrency;
  const Icon = isLoss ? TrendingDown : TrendingUp;

  return (
    <div
      className={cn(
        'rounded-md border p-2 text-xs',
        isLoss
          ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100'
          : 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-100',
        className
      )}
      data-testid="exchange-difference-note"
    >
      <p>
        {sourceIsBudget ? (
          <Trans>
            You send {sent}. You receive {received}, worth {receivedValue} today.
          </Trans>
        ) : destinationIsBudget ? (
          <Trans>
            You send {sent}, worth {sentValue} today. You receive {received}.
          </Trans>
        ) : (
          <Trans>
            You send {sent}, worth {sentValue} today. You receive {received}, worth {receivedValue}{' '}
            today.
          </Trans>
        )}
      </p>
      <p
        className="mt-1 flex items-center gap-1 font-semibold"
        data-testid="exchange-difference-amount"
      >
        <Icon className="h-3.5 w-3.5 shrink-0" />
        {isLoss ? (
          <Trans>Exchange loss: {difference}</Trans>
        ) : (
          <Trans>Exchange gain: {difference}</Trans>
        )}
      </p>
      {readyToAssign === 'changes' && (
        <p className="mt-1">
          {isLoss
            ? t`Ready to Assign goes down by this amount.`
            : t`Ready to Assign goes up by this amount.`}
        </p>
      )}
      {readyToAssign === 'counts' && (
        <p className="mt-1">
          {isLoss
            ? t`Ready to Assign counts this loss under "Currency rate changes".`
            : t`Ready to Assign counts this gain under "Currency rate changes".`}
        </p>
      )}
      <button
        type="button"
        className="mt-1 font-medium underline underline-offset-2 hover:no-underline"
        onClick={() => setExplain(true)}
      >
        <Trans>How this works</Trans>
      </button>
      <ExchangeDifferenceExplainer
        open={explain}
        onOpenChange={setExplain}
        example={{
          sent,
          received,
          sentValue: sourceIsBudget ? undefined : sentValue,
          receivedValue: destinationIsBudget ? undefined : receivedValue,
          difference,
          isLoss,
        }}
      />
    </div>
  );
}
