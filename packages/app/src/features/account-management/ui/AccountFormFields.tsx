import { useState, type ComponentProps, type ReactNode } from 'react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Check, ChevronsUpDown } from 'lucide-react';
import { useSheetPickers } from '@shared/hooks/useSheetPickers';
import { AccountTypeLabel } from '@entities/account/ui/AccountTypeLabel';
import { getAccountTypesByBudgetType } from '@entities/account/model/accountTypes';
import { Button } from '@shared/ui/button';
import { Input } from '@shared/ui/input';
import { Field } from '@shared/ui/field';
import { DatePickerButton } from '@shared/ui/DatePickerButton';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import { LiabilityNumberCell } from './LiabilityNumberCell';

/*
 * Form pieces shared by AddAccountDialog and EditAccountDialog. Each dialog
 * keeps its own state, submit logic and the fields only it has.
 */

export function AccountNameField({
  value,
  onChange,
  inputTestId,
}: {
  value: string;
  onChange: (value: string) => void;
  inputTestId?: string;
}) {
  const { t } = useLingui();
  return (
    <Field label={t`Account Name`} htmlFor="accountName" className="space-y-1">
      <Input
        className="h-8 sm:h-9"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t`Enter account name`}
        required
        data-testid={inputTestId}
      />
    </Field>
  );
}

export function AccountTypeField({
  value,
  onValueChange,
  onBudget,
  hint,
  triggerTestId,
}: {
  value: string;
  onValueChange: (value: string) => void;
  onBudget: boolean;
  hint?: ReactNode;
  triggerTestId?: string;
}) {
  const { t } = useLingui();
  const sheets = useSheetPickers();
  const [open, setOpen] = useState(false);
  const types = getAccountTypesByBudgetType(onBudget ? 'on' : 'off');
  if (sheets) {
    return (
      <Field label={t`Account Type`} htmlFor="accountType" className="space-y-1" hint={hint}>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              id="accountType"
              type="button"
              variant="outline"
              data-testid={triggerTestId}
              className="h-11 w-full justify-between border-input font-normal"
            >
              {value ? (
                <AccountTypeLabel type={value} />
              ) : (
                <span className="text-muted-foreground">{t`Select account type`}</span>
              )}
              <ChevronsUpDown className="size-4 opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent sheetTitle={t`Account Type`} className="p-2">
            {types.map((type) => (
              <Button
                key={type}
                type="button"
                variant="ghost"
                aria-pressed={value === type}
                className="h-12 w-full justify-between text-base font-normal"
                onClick={() => {
                  onValueChange(type);
                  setOpen(false);
                }}
              >
                <AccountTypeLabel type={type} />
                {value === type && <Check className="size-4" />}
              </Button>
            ))}
          </PopoverContent>
        </Popover>
      </Field>
    );
  }
  return (
    <Field label={t`Account Type`} htmlFor="accountType" className="space-y-1" hint={hint}>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger size="sm" className="w-full" data-testid={triggerTestId}>
          <SelectValue placeholder={t`Select account type`} />
        </SelectTrigger>
        <SelectContent>
          {types.map((type) => (
            <SelectItem key={type} value={type}>
              <AccountTypeLabel type={type} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

export function LiabilityDetails({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-2 sm:gap-3 p-2 sm:p-3 rounded-md border border-border/50 bg-muted/20">
      <div className="text-xs text-muted-foreground">
        <Trans>Liability details</Trans>
      </div>
      {children}
    </div>
  );
}

export function OriginalDebtField({
  value,
  onCommit,
  localizer,
  help,
}: {
  value: number;
  onCommit: (value: number) => void;
  localizer: Intl.NumberFormat;
  help?: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <Field label={t`Original Debt`} htmlFor="debtTotal" className="space-y-1" help={help}>
      <LiabilityNumberCell
        value={value}
        onCommit={onCommit}
        placeholder="e.g. 250000"
        localizer={localizer}
      />
    </Field>
  );
}

/** Read-only suggested payment; `value` is the decimal string to show. */
export function CalculatedMinPaymentField({ value }: { value: string }) {
  const { t } = useLingui();
  return (
    <Field label={t`Min. Monthly Payment (calculated)`} className="space-y-1">
      <Input
        className="h-8 sm:h-9"
        value={value}
        placeholder={t`Select target date to calculate`}
        disabled
      />
    </Field>
  );
}

export function StartDateField({
  value,
  onChange,
  help,
}: {
  value: string;
  onChange: (value: string) => void;
  help?: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <Field label={t`Start Date`} htmlFor="startDate" className="space-y-1" help={help}>
      <DatePickerButton value={value} onChange={onChange} />
    </Field>
  );
}

export function TargetDateField({
  value,
  onChange,
  help,
}: {
  value: string;
  onChange: (value: string) => void;
  help?: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <Field
      label={t`Target Payoff Date (optional)`}
      htmlFor="targetDate"
      className="space-y-1"
      help={help}
    >
      <DatePickerButton value={value} onChange={onChange} />
    </Field>
  );
}

/** Looks like the submit button, but only explains that a type is needed. */
export function SelectTypeFirstButton({
  size,
  className,
  children,
}: {
  size?: ComponentProps<typeof Button>['size'];
  className: string;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size={size} type="button" className={className}>
          {children}
        </Button>
      </PopoverTrigger>
      <PopoverContent sheet={false} className="w-auto p-3" side="top">
        <p className="text-sm">
          <Trans>Please select an account type first</Trans>
        </p>
      </PopoverContent>
    </Popover>
  );
}
