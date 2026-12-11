import { AccountTypeLabel } from '@entities/account/ui/AccountTypeLabel';
import { Trans } from '@lingui/react/macro';
/**
 * Account Group Section Component
 *
 * Collapsible section displaying a group of accounts with trends and sparklines.
 * When `tight` is set, renders a sticky one-row group header and dense account rows
 * (Mobile Tight layout — same density language as Planning).
 */

import { Link } from 'react-router-dom';
import { Card, CardContent, CardHeader } from '@shared/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@shared/ui/collapsible';
import { ChevronDown, ChevronUp, TrendingUp, TrendingDown, Wallet } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { trendTextClass } from '@shared/lib/amount-color';
import { isCryptoCurrency } from '@budgero/core/browser';
import { CryptoIcon } from '@entities/currency/ui/CryptoIcon';
import { getAccountTypeDefinition } from '@entities/account/model/accountTypes';
import {
  MOBILE_TIGHT_ROW_PY,
  OPAQUE_CARD_SURFACE,
} from '@features/budget-planning/ui/mobile-table-columns';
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
  /** Mobile Tight: sticky one-row header + dense account rows (no Card chrome). */
  tight?: boolean;
}

function getAccountTypeStyle(acc: {
  Type?: string;
  Currency?: string;
  Name?: string;
  Metadata?: string | Record<string, unknown>;
}) {
  const accountTypeDef = getAccountTypeDefinition(acc.Type || '');

  if (accountTypeDef) {
    return {
      bgColor: accountTypeDef.color,
      Icon: accountTypeDef.icon,
    };
  }

  // Investment types (for legacy support)
  const type = (acc?.Type || '').toLowerCase();
  const name = (acc?.Name || '').toLowerCase();

  if (
    ['investment', '401k', 'ira', 'brokerage'].includes(type) ||
    /invest|401k|ira|brokerage/.test(name)
  ) {
    return { bgColor: 'hsl(270, 50%, 50%)', Icon: TrendingUp };
  }

  return { bgColor: 'hsl(210, 10%, 50%)', Icon: Wallet };
}

function AccountBalance({
  account,
  isLiability,
  formatCurrency,
  budgetCurrency,
  formatInCurrency,
  dense,
}: {
  account: Account;
  isLiability: boolean;
  formatCurrency: (value: number) => string;
  budgetCurrency?: string;
  formatInCurrency?: (currency: string, value: number) => string;
  dense?: boolean;
}) {
  const balance = account.BalanceConverted ?? account.BalanceNative ?? 0;
  const nativeBalance = account.Balance ?? account.BalanceNative ?? 0;
  const showNative =
    !!formatInCurrency &&
    !!budgetCurrency &&
    !!account.Currency &&
    account.Currency !== budgetCurrency;

  if (showNative) {
    return (
      <div className="text-right">
        <div
          className={cn(
            'font-bold tabular-nums',
            dense ? 'text-[0.6875rem]' : 'text-xs sm:text-base'
          )}
          data-testid="account-native-balance"
        >
          {formatInCurrency(
            account.Currency!,
            isLiability ? Math.abs(nativeBalance) : nativeBalance
          )}
        </div>
        {!dense && (
          <div
            className="text-[0.625rem] sm:text-xs text-muted-foreground tabular-nums"
            data-testid="account-converted-balance"
          >
            ≈ {formatCurrency(isLiability ? Math.abs(balance) : balance)}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn('font-bold tabular-nums', dense ? 'text-[0.6875rem]' : 'text-xs sm:text-base')}
    >
      {formatCurrency(isLiability ? Math.abs(balance) : balance)}
    </div>
  );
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
  tight = false,
}: AccountGroupSectionProps) {
  if (accounts.length === 0) return null;

  const total = accounts.reduce(
    (sum, acc) => sum + (acc.BalanceConverted ?? acc.BalanceNative ?? 0),
    0
  );

  if (tight) {
    return (
      <Collapsible open={isOpen} onOpenChange={onToggle}>
        <div className="border-b border-border/40">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className={cn(
                'flex w-full items-center gap-1.5 px-2 text-left select-none',
                'sticky z-20 top-[var(--accounts-chrome-offset,0px)]',
                OPAQUE_CARD_SURFACE,
                'border-b border-border/50 shadow-sm',
                'motion-safe:transition-shadow motion-safe:duration-150',
                MOBILE_TIGHT_ROW_PY
              )}
              data-accounts-group-sticky=""
              aria-expanded={isOpen}
            >
              <ChevronDown
                className={cn(
                  'h-2.5 w-2.5 shrink-0 text-muted-foreground/50 motion-safe:transition-transform',
                  !isOpen && '-rotate-90'
                )}
              />
              <span className="min-w-0 flex-1 truncate text-[0.625rem] font-semibold uppercase tracking-wide text-foreground/90">
                {title}
              </span>
              <span
                className="shrink-0 text-[0.6875rem] font-semibold tabular-nums"
                data-testid="account-group-total"
              >
                {formatCurrency(isLiability ? Math.abs(total) : total)}
              </span>
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="divide-y divide-border/30">
              {accounts.map((account) => {
                const { bgColor, Icon } = getAccountTypeStyle(account);
                return (
                  <Link key={account.ID} to={`/accounts/${account.ID}`}>
                    <div
                      className={cn(
                        'flex items-center gap-2 px-2 hover:bg-muted/40 transition-colors',
                        MOBILE_TIGHT_ROW_PY
                      )}
                    >
                      <div
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                        style={{
                          backgroundColor: `color-mix(in srgb, ${bgColor} 18%, transparent)`,
                          color: bgColor,
                        }}
                      >
                        {account.Currency && isCryptoCurrency(account.Currency) ? (
                          <CryptoIcon code={account.Currency} className="h-3 w-3" />
                        ) : (
                          <Icon className="h-3 w-3" />
                        )}
                      </div>
                      <span className="min-w-0 flex-1 truncate text-[0.6875rem] font-medium">
                        {account.Name}
                      </span>
                      <AccountBalance
                        account={account}
                        isLiability={isLiability}
                        formatCurrency={formatCurrency}
                        budgetCurrency={budgetCurrency}
                        formatInCurrency={formatInCurrency}
                        dense
                      />
                    </div>
                  </Link>
                );
              })}
            </div>
          </CollapsibleContent>
        </div>
      </Collapsible>
    );
  }

  return (
    <Collapsible open={isOpen} onOpenChange={onToggle}>
      <Card>
        <CollapsibleTrigger asChild>
          <CardHeader className="cursor-pointer hover:bg-muted/50 transition-colors">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
                <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                  {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
                  <span className="font-semibold text-sm sm:text-base">{title}</span>
                </div>
                <div className="hidden sm:flex items-center gap-2 text-sm">
                  {trend.change >= 0 ? (
                    <TrendingUp className="h-4 w-4 text-green-600" />
                  ) : (
                    <TrendingDown className="h-4 w-4 text-red-600" />
                  )}
                  <div className="flex flex-col leading-tight">
                    <span className={cn('font-medium', trendTextClass(trend.change))}>
                      {trend.percentage >= 0 ? '+' : ''}
                      {trend.percentage.toFixed(1)}%
                    </span>
                    <span className="text-muted-foreground text-xs">
                      <Trans>{periodLabel} change</Trans>
                    </span>
                  </div>
                </div>
              </div>
              <div
                className="text-sm sm:text-xl font-bold tabular-nums shrink-0"
                data-testid="account-group-total"
              >
                {formatCurrency(isLiability ? Math.abs(total) : total)}
              </div>
            </div>
          </CardHeader>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CardContent className="pt-0 space-y-1 sm:space-y-3">
            {accounts.map((account) => {
              const { bgColor, Icon } = getAccountTypeStyle(account);

              return (
                <Link key={account.ID} to={`/accounts/${account.ID}`}>
                  <div className="flex items-center justify-between p-1.5 sm:p-3 rounded-lg hover:bg-muted/50 transition-colors group gap-2">
                    <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                      <div
                        className="w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: `color-mix(in srgb, ${bgColor} 18%, transparent)`,
                          color: bgColor,
                        }}
                      >
                        {account.Currency && isCryptoCurrency(account.Currency) ? (
                          <CryptoIcon
                            code={account.Currency}
                            className="h-4 w-4 sm:h-[18px] sm:w-[18px]"
                          />
                        ) : (
                          <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium text-xs sm:text-base truncate">
                          {account.Name}
                        </div>
                        <div className="text-[0.625rem] sm:text-sm text-muted-foreground capitalize">
                          <AccountTypeLabel type={account.Type} />
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 sm:gap-4 shrink-0">
                      <div className="hidden sm:block">
                        <AccountSparkline
                          accountId={account.ID}
                          strokeColor={chartColor}
                          accountName={account.Name || ''}
                          periodMonths={periodMonths}
                        />
                      </div>
                      <AccountBalance
                        account={account}
                        isLiability={isLiability}
                        formatCurrency={formatCurrency}
                        budgetCurrency={budgetCurrency}
                        formatInCurrency={formatInCurrency}
                      />
                    </div>
                  </div>
                </Link>
              );
            })}
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
