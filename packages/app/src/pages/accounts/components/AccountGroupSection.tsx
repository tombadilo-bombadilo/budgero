import { AccountTypeLabel } from '@entities/account/ui/AccountTypeLabel';
import { Trans } from '@lingui/react/macro';
/**
 * Account Group Section Component
 *
 * Collapsible section displaying a group of accounts with trends and sparklines.
 */

import { Link } from 'react-router-dom';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@shared/ui/collapsible';
import { ChevronDown, ChevronRight, TrendingUp, TrendingDown } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { trendTextClass } from '@shared/lib/amount-color';
import { formatLiabilityBalance } from '@entities/account/lib/liability-balance';
import { AccountGlyph } from '@entities/account/ui/AccountGlyph';
import { AccountTypeEnum, getAccountTypeDefinition } from '@entities/account/model/accountTypes';
import { AccountSparkline } from './AccountSparkline';

interface Account {
  ID: number;
  Name?: string;
  Type?: string;
  Currency?: string;
  /** Native balance as shown on the page (scheduled future rows removed). */
  Balance?: number;
  BalanceNative?: number;
  BalanceConverted?: number;
  Metadata?: string | Record<string, unknown>;
}

interface GroupTrend {
  change: number;
  percentage: number;
}

interface AccountGroupSectionProps {
  title: string;
  accounts: Account[];
  isOpen: boolean;
  onToggle: () => void;
  trend: GroupTrend;
  periodLabel: string;
  periodMonths: number;
  chartColor: string;
  isLiability?: boolean;
  /** Formats a budget-currency milliunit amount (totals, same-currency accounts). */
  formatCurrency: (value: number) => string;
  /** The budget's currency; accounts in another currency show their own balance first. */
  budgetCurrency?: string;
  /** Formats a milliunit amount in `currency` (the account's own format). */
  formatInCurrency?: (currency: string, value: number) => string;
}

function accountIconType({ Type: type, Name: name }: Account) {
  if (getAccountTypeDefinition(type ?? '')) return type;
  // Legacy investment accounts predate the canonical type names.
  return /^(401k|ira|brokerage)$/i.test(type ?? '') || /invest|401k|ira|brokerage/i.test(name ?? '')
    ? AccountTypeEnum.INVESTMENT
    : type;
}

export function AccountGroupSection({
  title,
  accounts,
  isOpen,
  onToggle,
  trend,
  periodLabel,
  periodMonths,
  chartColor,
  isLiability = false,
  formatCurrency,
  budgetCurrency,
  formatInCurrency,
}: AccountGroupSectionProps) {
  if (accounts.length === 0) return null;

  const total = accounts.reduce(
    (sum, acc) => sum + (acc.BalanceConverted ?? acc.BalanceNative ?? 0),
    0
  );
  const formatBalance = (value: number, format: (amount: number) => string) =>
    isLiability ? formatLiabilityBalance(value, format) : format(value);

  return (
    <Collapsible open={isOpen} onOpenChange={onToggle}>
      <section className="overflow-hidden rounded-xl border border-border/60 bg-card">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className={cn(
              'flex w-full cursor-pointer items-center justify-between gap-2 bg-primary/[0.055] px-3 py-2 text-left transition-colors hover:bg-primary/[0.09] sm:px-4 sm:py-2.5',
              isOpen && 'border-b border-border/50'
            )}
          >
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <div className="flex shrink-0 items-center gap-1.5">
                <ChevronDown
                  className={cn(
                    'size-3.5 text-muted-foreground motion-safe:transition-transform',
                    !isOpen && '-rotate-90'
                  )}
                />
                <span className="text-[0.6875rem] font-semibold uppercase tracking-wide text-foreground sm:text-xs">
                  {title}
                </span>
              </div>
              <div className="hidden items-center gap-1.5 text-xs sm:flex">
                {trend.change >= 0 ? (
                  <TrendingUp className="size-3.5 text-green-600" />
                ) : (
                  <TrendingDown className="size-3.5 text-red-600" />
                )}
                <span className={cn('font-medium tabular-nums', trendTextClass(trend.change))}>
                  {trend.percentage >= 0 ? '+' : ''}
                  {trend.percentage.toFixed(1)}%
                </span>
                <span className="text-muted-foreground">
                  <Trans>{periodLabel} change</Trans>
                </span>
              </div>
            </div>
            <div
              className="shrink-0 text-xs font-bold tabular-nums text-foreground sm:text-sm"
              data-testid="account-group-total"
            >
              {formatBalance(total, formatCurrency)}
            </div>
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="divide-y divide-border/50">
            {accounts.map((account) => {
              const balance = account.BalanceConverted ?? account.BalanceNative ?? 0;
              const nativeBalance = account.Balance ?? account.BalanceNative ?? 0;
              // Foreign-currency accounts lead with their own balance (what the
              // bank shows); the budget-currency value is what totals add up.
              const showNative =
                !!formatInCurrency &&
                !!budgetCurrency &&
                !!account.Currency &&
                account.Currency !== budgetCurrency;

              return (
                <Link
                  key={account.ID}
                  to={`/accounts/${account.ID}`}
                  className="group flex items-center justify-between gap-2 px-3 py-2.5 transition-colors hover:bg-muted/40 sm:px-4"
                >
                  <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
                    <AccountGlyph
                      type={accountIconType(account)}
                      currency={account.Currency}
                      variant="chip"
                      className="size-8"
                    />
                    <div className="min-w-0">
                      <div className="truncate text-[0.8125rem] font-medium text-foreground sm:text-sm">
                        {account.Name}
                      </div>
                      <div className="text-xs capitalize text-muted-foreground">
                        <AccountTypeLabel type={account.Type} />
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 sm:gap-4">
                    <div className="hidden sm:block">
                      <AccountSparkline
                        accountId={account.ID}
                        strokeColor={chartColor}
                        accountName={account.Name || ''}
                        periodMonths={periodMonths}
                      />
                    </div>
                    <div className="text-right tabular-nums">
                      {showNative ? (
                        <>
                          <div
                            className="text-[0.8125rem] font-semibold text-foreground sm:text-sm"
                            data-testid="account-native-balance"
                          >
                            {formatBalance(nativeBalance, (value) =>
                              formatInCurrency(account.Currency!, value)
                            )}
                          </div>
                          <div
                            className="text-[0.6875rem] text-muted-foreground sm:text-xs"
                            data-testid="account-converted-balance"
                          >
                            ≈ {formatBalance(balance, formatCurrency)}
                          </div>
                        </>
                      ) : (
                        <div className="text-[0.8125rem] font-semibold text-foreground sm:text-sm">
                          {formatBalance(balance, formatCurrency)}
                        </div>
                      )}
                    </div>
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5" />
                  </div>
                </Link>
              );
            })}
          </div>
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}
