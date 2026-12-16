import { Trans } from '@lingui/react/macro';
import React from 'react';
import { Button } from '@shared/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/ui/popover';
import DateRangePicker from '@shared/ui/date-range-picker';
import { CalendarDays, ChevronDown } from 'lucide-react';
import type { DateRange } from 'react-day-picker';

export interface AccountDateRangeControlsProps {
  dateRange: DateRange | undefined;
  periodLabel: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDateRangeChange: (range: DateRange | undefined) => void;
  variant: 'mobile' | 'desktop';
}

/**
 * Date range picker control for filtering transactions.
 * Supports both mobile and desktop variants.
 */
export const AccountDateRangeControls = React.memo(function AccountDateRangeControls({
  dateRange,
  periodLabel,
  open,
  onOpenChange,
  onDateRangeChange,
  variant,
}: AccountDateRangeControlsProps) {
  if (variant === 'mobile') {
    return (
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            className="h-auto min-h-9 w-full justify-between gap-2 rounded-none border-t border-border/50 bg-muted/40 text-xs font-medium text-muted-foreground"
          >
            <CalendarDays className="size-3.5" />
            <span className="flex-1 whitespace-normal text-left">{periodLabel}</span>
            <ChevronDown className="size-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent sheetTitle={<Trans>Date range</Trans>} className="w-full p-4" align="start">
          <DateRangePicker value={dateRange} onChange={onDateRangeChange} className="w-full" />
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className="w-auto justify-between gap-2 rounded-xl border-border/60 bg-card text-sm font-medium hover:bg-muted/40"
        >
          <span className="flex items-center gap-2">
            <CalendarDays className="h-4 w-4" />
            <span className="hidden lg:inline">{periodLabel}</span>
            <span className="lg:hidden">
              <Trans>Date Range</Trans>
            </span>
          </span>
          <span className="text-muted-foreground text-xs">
            <Trans>Adjust</Trans>
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent sheetTitle={<Trans>Date range</Trans>} className="w-full p-4" align="end">
        <DateRangePicker value={dateRange} onChange={onDateRangeChange} className="w-full" />
      </PopoverContent>
    </Popover>
  );
});
