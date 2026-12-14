import { Trans, useLingui } from '@lingui/react/macro';
import { useId, type ReactNode } from 'react';
import type { CategoryPriorityMode } from '@budgero/core/browser';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import { HelpTooltip } from '@shared/ui/HelpTooltip';

const FUNDING_PRIORITY_LABELS = ['Highest', 'High', 'Normal', 'Low', 'Lowest'];

export function FundingPriorityInput({
  value,
  onChange,
  mode,
  disabled = false,
  compact = false,
  trailing,
}: {
  value: string;
  onChange: (value: string) => void;
  mode: CategoryPriorityMode;
  disabled?: boolean;
  compact?: boolean;
  /** Optional inline control placed beside the input in compact mode (e.g. Apply button). */
  trailing?: ReactNode;
}) {
  const { t } = useLingui();

  const id = useId();

  if (compact) {
    return (
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1">
          <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
            <Trans>Funding priority</Trans>
          </Label>
          <HelpTooltip contentClassName="max-w-52 text-xs" iconClassName="size-3">
            <Trans>Lower numbers are funded first.</Trans>
          </HelpTooltip>
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {mode === 'five-levels' ? (
            <Select value={value} onValueChange={onChange} disabled={disabled}>
              <SelectTrigger
                id={id}
                size="sm"
                className="h-7 w-auto min-w-[7.5rem] rounded-lg border-border/60 bg-card px-2 text-xs shadow-none"
              >
                <SelectValue placeholder={t`Mixed`} />
              </SelectTrigger>
              <SelectContent>
                {FUNDING_PRIORITY_LABELS.map((label, index) => (
                  <SelectItem key={label} value={String(index + 1)} className="text-xs">
                    {index + 1} — {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              id={id}
              type="number"
              min={1}
              max={Number.MAX_SAFE_INTEGER}
              step={1}
              value={value}
              placeholder={t`Mixed`}
              onChange={(event) => onChange(event.target.value)}
              disabled={disabled}
              className="h-7 w-20 rounded-lg border-border/60 bg-card px-2 text-xs shadow-none"
            />
          )}
          {trailing}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        <Trans>Funding priority</Trans>
      </Label>
      {mode === 'five-levels' ? (
        <Select value={value} onValueChange={onChange} disabled={disabled}>
          <SelectTrigger id={id}>
            <SelectValue placeholder={t`Mixed`} />
          </SelectTrigger>
          <SelectContent>
            {FUNDING_PRIORITY_LABELS.map((label, index) => (
              <SelectItem key={label} value={String(index + 1)}>
                {index + 1} — {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          id={id}
          type="number"
          min={1}
          max={Number.MAX_SAFE_INTEGER}
          step={1}
          value={value}
          placeholder={t`Mixed`}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        />
      )}
      <p className="text-xs text-muted-foreground">
        <Trans>Lower numbers are funded first.</Trans>
      </p>
    </div>
  );
}
