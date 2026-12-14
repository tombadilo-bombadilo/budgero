import { Trans, useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import {
  AccountDateRangeControls,
  type AccountDateRangeControlsProps,
} from './AccountDateRangeControls';
import { FlowStat } from './FlowStat';

interface MobileRegisterSummaryProps extends Omit<AccountDateRangeControlsProps, 'variant'> {
  balances?: { current: string; cleared: string };
  inflow: string;
  outflow: string;
  /** Rate-driven value-change stat row (foreign-currency accounts only). */
  valueChangeSlot?: ReactNode;
}

export function MobileRegisterSummary({
  balances,
  inflow,
  outflow,
  valueChangeSlot,
  ...dates
}: MobileRegisterSummaryProps) {
  const { t } = useLingui();
  return (
    <section className="overflow-hidden rounded-xl border border-border/60 bg-card">
      <div className="grid grid-cols-2 gap-x-3 gap-y-2 px-3 py-2.5 tabular-nums [overflow-wrap:anywhere] [&>*:nth-child(even)]:text-right">
        {balances && (
          <>
            <div>
              <p className="text-[0.6875rem] text-muted-foreground">
                <Trans>Balance</Trans>
              </p>
              <p className="text-base font-bold tracking-tight">{balances.current}</p>
            </div>
            <div>
              <p className="text-[0.6875rem] text-muted-foreground">
                <Trans>Cleared</Trans>
              </p>
              <p className="text-sm font-medium leading-6">{balances.cleared}</p>
            </div>
          </>
        )}
        <FlowStat icon={ArrowUpRight} label={t`Inflow`} value={inflow} color="success" size="sm" />
        <div className="[&_div]:justify-end">
          <FlowStat
            icon={ArrowDownRight}
            label={t`Outflow`}
            value={outflow}
            color="destructive"
            size="sm"
          />
        </div>
      </div>
      {valueChangeSlot && <div className="border-t border-border/50">{valueChangeSlot}</div>}
      <AccountDateRangeControls {...dates} variant="mobile" />
    </section>
  );
}
