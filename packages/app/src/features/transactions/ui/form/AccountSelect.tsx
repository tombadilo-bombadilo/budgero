import { useLingui, Trans } from '@lingui/react/macro';
/**
 * Account Select Components
 *
 * From/To account selectors for transactions and transfers.
 */

import * as React from 'react';
import { Check, ChevronsUpDown, CreditCard } from 'lucide-react';
import { Button } from '@shared/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@shared/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/ui/popover';
import { AutofillIndicator } from '@shared/ui/autofill-indicator';
import { useComboboxKeyboardEntry } from '@shared/hooks/useComboboxKeyboardEntry';
import { cn } from '@shared/lib/utils';
import { TRANSACTION_FIELD_CLASS } from './transaction-field';

import type { TransactionType } from './TransactionTypeSelector';

interface Account {
  ID: number;
  Name?: string;
  Currency?: string;
}

interface AccountComboboxProps {
  value: string;
  onChange: (value: string) => void;
  accounts: Account[];
  disabled: boolean;
  placeholder: string;
  testId: string;
  /** Type to open, Enter/Tab picks and moves on (see useComboboxKeyboardEntry). */
  keyboardEntry?: boolean;
}

function AccountCombobox({
  value,
  onChange,
  accounts,
  disabled,
  placeholder,
  testId,
  keyboardEntry = false,
}: AccountComboboxProps) {
  const { t } = useLingui();

  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState('');
  const selectedAccount = accounts.find((account) => account.ID.toString() === value);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const entry = useComboboxKeyboardEntry({
    enabled: keyboardEntry,
    triggerRef,
    openWithSearch: (typed) => {
      setSearch(typed);
      setOpen(true);
    },
    close: () => setOpen(false),
  });

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setSearch('');
  };

  const handleSelect = (accountId: string) => {
    onChange(accountId);
    entry.onPicked();
    handleOpenChange(false);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange} modal>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          role="combobox"
          aria-label={placeholder}
          aria-expanded={open}
          disabled={disabled}
          onKeyDown={entry.onTriggerKeyDown}
          className={cn(
            'justify-between text-left',
            TRANSACTION_FIELD_CLASS,
            !selectedAccount && 'text-muted-foreground'
          )}
          data-testid={testId}
        >
          <span className="truncate">{selectedAccount?.Name || placeholder}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        sheet="list"
        sheetTitle={t`Account`}
        className="w-[var(--radix-popover-trigger-width)] min-w-[240px] p-0"
        align="start"
        onOpenAutoFocus={entry.onOpenAutoFocus}
        onCloseAutoFocus={entry.onCloseAutoFocus}
      >
        <Command loop>
          <CommandInput
            placeholder={t`Search accounts…`}
            value={search}
            onValueChange={setSearch}
            onKeyDown={entry.onInputKeyDown}
          />
          <CommandList className="max-h-[44dvh] overscroll-contain">
            <CommandEmpty>
              <Trans>No matching accounts.</Trans>
            </CommandEmpty>
            <CommandGroup heading={t`Accounts`}>
              {accounts.map((account) => {
                const accountId = account.ID.toString();
                const accountName = account.Name || t`Unnamed account`;
                return (
                  <CommandItem
                    key={account.ID}
                    value={`${accountName} ${accountId}`}
                    onSelect={() => handleSelect(accountId)}
                  >
                    <Check
                      className={cn('h-4 w-4', value === accountId ? 'opacity-100' : 'opacity-0')}
                    />
                    <span className="truncate">{accountName}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

interface FromAccountSelectProps {
  value: string;
  onChange: (value: string) => void;
  accounts: Account[];
  isLoading: boolean;
  transactionType: TransactionType;
  showAutofillIndicator?: boolean;
  keyboardEntry?: boolean;
}

export function FromAccountSelect({
  value,
  onChange,
  accounts,
  isLoading,
  transactionType,
  showAutofillIndicator = false,
  keyboardEntry = false,
}: FromAccountSelectProps) {
  const { t } = useLingui();

  return (
    <div className="space-y-1.5 sm:space-y-2 w-full">
      <div className="flex items-center gap-2">
        {transactionType === 'transfer' ? (
          <span className="text-destructive font-semibold text-lg leading-none w-4 text-center shrink-0">
            −
          </span>
        ) : (
          <div className="relative">
            <CreditCard className="h-4 w-4 text-muted-foreground" />
            <AutofillIndicator
              show={showAutofillIndicator}
              className="absolute -top-0.5 -right-0.5"
            />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <AccountCombobox
            value={value}
            onChange={onChange}
            accounts={accounts}
            disabled={isLoading}
            placeholder={
              isLoading
                ? t`Loading accounts...`
                : transactionType === 'transfer'
                  ? t`Select from account`
                  : t`Select account`
            }
            testId="transaction-from-account-select"
            keyboardEntry={keyboardEntry}
          />
        </div>
      </div>
    </div>
  );
}

interface ToAccountSelectProps {
  value: string;
  onChange: (value: string) => void;
  accounts: Account[];
  excludeAccountId: string;
  isLoading: boolean;
  keyboardEntry?: boolean;
}

export function ToAccountSelect({
  value,
  onChange,
  accounts,
  excludeAccountId,
  isLoading,
  keyboardEntry = false,
}: ToAccountSelectProps) {
  const { t } = useLingui();

  const filteredAccounts = accounts.filter((account) => account.ID.toString() !== excludeAccountId);

  return (
    <div className="space-y-2 w-full">
      <div className="flex items-center gap-2">
        <span className="text-success font-semibold text-lg leading-none w-4 text-center shrink-0">
          +
        </span>
        <div className="min-w-0 flex-1">
          <AccountCombobox
            value={value}
            onChange={onChange}
            accounts={filteredAccounts}
            disabled={isLoading}
            placeholder={isLoading ? t`Loading accounts...` : t`Select to account`}
            testId="transaction-to-account-select"
            keyboardEntry={keyboardEntry}
          />
        </div>
      </div>
    </div>
  );
}
