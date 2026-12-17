import { Trans, useLingui } from '@lingui/react/macro';
import * as React from 'react';
import { Check, ChevronsUpDown, Plus, Tag, X } from 'lucide-react';
import { useAddLabel } from '@entities/label/api/label-directory';
import { getErrorMessage } from '@shared/lib/errors';
import { Input } from '@shared/ui/input';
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
import { cn } from '@shared/lib/utils';
import { useComboboxKeyboardEntry } from '@shared/hooks/useComboboxKeyboardEntry';
import { hexToRgba } from '@shared/lib/color/hex';
import { useLabels } from '@entities/label/api/useLabels';
import type { LabelListItem } from '@budgero/core/browser';

export interface LabelComboboxProps {
  budgetId: number;
  value: number | null | undefined;
  onChange: (next: number | null) => void;
  placeholder?: string;
  /** The surrounding form supplies the icon and field surface. */
  plainTrigger?: boolean;
  triggerClassName?: string;
  popoverContentClassName?: string;
  disabled?: boolean;
  allowClear?: boolean;
  labels?: LabelListItem[];
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Type to open, Enter/Tab picks and moves on (see useComboboxKeyboardEntry). */
  keyboardEntry?: boolean;
}

export function LabelCombobox({
  budgetId,
  value,
  onChange,
  placeholder: placeholderProp,
  plainTrigger = false,
  triggerClassName,
  popoverContentClassName,
  disabled = false,
  allowClear = true,
  labels: providedLabels,
  defaultOpen = false,
  onOpenChange,
  keyboardEntry = false,
}: LabelComboboxProps) {
  const { t } = useLingui();
  const placeholder = placeholderProp ?? t`No label`;
  const [open, setOpen] = React.useState(defaultOpen);
  const [search, setSearch] = React.useState('');
  const [creating, setCreating] = React.useState(false);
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
  const labelsQuery = useLabels(budgetId, providedLabels === undefined);
  const labels = providedLabels ?? labelsQuery.labels;
  const isFetching = providedLabels === undefined && labelsQuery.isFetching;

  React.useEffect(() => {
    onOpenChange?.(open);
  }, [onOpenChange, open]);

  const selectedId =
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  const selectedLabel = React.useMemo(
    () => labels.find((label) => label.ID === selectedId) ?? null,
    [labels, selectedId]
  );

  const normalizedSearch = search.trim().toLowerCase();
  const filteredLabels = React.useMemo(() => {
    if (!normalizedSearch) return labels;
    return labels.filter((label) => label.Name.toLowerCase().includes(normalizedSearch));
  }, [labels, normalizedSearch]);

  const handleOpenChange = React.useCallback((nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setCreating(false);
      setSearch('');
    }
  }, []);

  const handleSelect = React.useCallback(
    (nextLabelId: number | null) => {
      if ((selectedId ?? null) !== nextLabelId) {
        onChange(nextLabelId);
      }
      entry.onPicked();
      handleOpenChange(false);
    },
    [onChange, selectedId, entry, handleOpenChange]
  );

  const triggerStyle =
    selectedLabel && !plainTrigger
      ? {
          backgroundColor: hexToRgba(selectedLabel.Color, 0.1),
          borderColor: hexToRgba(selectedLabel.Color, 0.42),
        }
      : undefined;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled || isFetching}
          onKeyDown={entry.onTriggerKeyDown}
          className={cn(
            'w-full justify-between text-left font-normal hover:text-foreground focus-visible:text-foreground',
            selectedLabel ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            triggerClassName
          )}
          style={triggerStyle}
        >
          <span className="flex items-center gap-2 min-w-0">
            {selectedLabel ? (
              <span
                className="h-2.5 w-2.5 rounded-full border border-white/60 shrink-0"
                style={{ backgroundColor: selectedLabel.Color }}
                aria-hidden
              />
            ) : plainTrigger ? null : (
              <Tag className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            )}
            <span className="truncate">{selectedLabel?.Name ?? placeholder}</span>
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>

      <PopoverContent
        sheet={creating ? 'auto' : 'list'}
        sheetTitle={creating ? t`Create label` : t`Label`}
        className={cn('w-[300px] p-0', popoverContentClassName)}
        align="start"
        onOpenAutoFocus={entry.onOpenAutoFocus}
        onCloseAutoFocus={entry.onCloseAutoFocus}
      >
        {creating ? (
          <NewLabel
            budgetId={budgetId}
            labels={labels}
            initialName={search.trim()}
            onSelect={handleSelect}
            onCancel={() => setCreating(false)}
          />
        ) : (
          <Command loop>
            <CommandInput
              placeholder={t`Search labels...`}
              value={search}
              onValueChange={setSearch}
              onKeyDown={entry.onInputKeyDown}
              disabled={disabled || isFetching}
            />
            {budgetId > 0 &&
              !labels.some((label) => label.Name.toLowerCase() === normalizedSearch) && (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-11 w-full shrink-0 justify-start px-3 text-primary"
                  onClick={() => setCreating(true)}
                >
                  <Plus className="size-4" />
                  <span className="truncate">
                    {normalizedSearch ? t`Create “${search.trim()}”` : t`Create label`}
                  </span>
                </Button>
              )}
            <CommandList>
              <CommandEmpty>
                {normalizedSearch
                  ? t`No matching labels.`
                  : labels.length === 0
                    ? t`No labels yet.`
                    : t`Type to filter labels.`}
              </CommandEmpty>

              {allowClear && (
                <CommandGroup heading={t`Actions`}>
                  <CommandItem
                    value="__clear_label__"
                    onSelect={() => handleSelect(null)}
                    className="flex items-center gap-2 text-foreground data-[selected=true]:bg-muted/80 data-[selected=true]:text-foreground"
                  >
                    <X className="h-4 w-4" />
                    <span>
                      <Trans>Clear label</Trans>
                    </span>
                    <Check
                      className={cn(
                        'ml-auto h-4 w-4',
                        selectedId === null ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                  </CommandItem>
                </CommandGroup>
              )}

              <CommandGroup heading={t`Labels`}>
                {filteredLabels.map((label) => (
                  <CommandItem
                    key={label.ID}
                    value={`${label.Name} ${label.Color}`}
                    onSelect={() => handleSelect(label.ID)}
                    className="flex items-center gap-2 text-foreground data-[selected=true]:bg-muted/80 data-[selected=true]:text-foreground"
                    style={
                      selectedId === label.ID
                        ? {
                            backgroundColor: hexToRgba(label.Color, 0.12),
                            boxShadow: `inset 2px 0 0 ${hexToRgba(label.Color, 0.9)}`,
                          }
                        : undefined
                    }
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full border border-white/60 shrink-0"
                      style={{ backgroundColor: label.Color }}
                      aria-hidden
                    />
                    <span className="truncate flex-1">{label.Name}</span>
                    {label.UsageCount > 0 && (
                      <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
                        {label.UsageCount}
                      </span>
                    )}
                    <Check
                      className={cn(
                        'h-4 w-4',
                        selectedId === label.ID ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        )}
      </PopoverContent>
    </Popover>
  );
}

// Render inside the current picker so the transaction stays mounted and a
// mobile user never has to dismiss a second sheet to get back to the form.
function NewLabel({
  budgetId,
  labels,
  initialName,
  onSelect,
  onCancel,
}: {
  budgetId: number;
  labels: LabelListItem[];
  initialName: string;
  onSelect: (id: number) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const add = useAddLabel();
  const [name, setName] = React.useState(initialName);
  const [color, setColor] = React.useState('#6b7280');
  const trimmed = name.trim();
  const existing = labels.find((label) => label.Name.toLowerCase() === trimmed.toLowerCase());
  function save() {
    if (!trimmed || add.isPending) return;
    if (existing) {
      onSelect(existing.ID);
      return;
    }
    add.mutate(
      { budgetId, name: trimmed, color: color.toUpperCase() },
      { onSuccess: (id) => onSelect(id) }
    );
  }
  return (
    <div className="space-y-4 p-4">
      <div className="flex gap-2">
        <Input
          type="color"
          className="size-11 shrink-0 cursor-pointer p-1"
          aria-label={t`Label color`}
          value={existing?.Color ?? color}
          disabled={!!existing || add.isPending}
          onChange={(event) => setColor(event.target.value)}
        />
        <Input
          className="h-11"
          aria-label={t`Name`}
          placeholder={t`Enter a label name`}
          value={name}
          disabled={add.isPending}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              save();
            }
          }}
        />
      </div>
      {add.error && (
        <p role="alert" className="text-sm text-destructive">
          {getErrorMessage(add.error, t`Could not add label`)}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          className="h-11 flex-1"
          disabled={add.isPending}
          onClick={onCancel}
        >
          <Trans>Cancel</Trans>
        </Button>
        <Button
          type="button"
          className="h-11 flex-1"
          disabled={!trimmed || add.isPending}
          onClick={save}
        >
          {existing ? t`Select` : t`Create`}
        </Button>
      </div>
    </div>
  );
}
