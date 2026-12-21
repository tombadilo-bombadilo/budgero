import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { Label } from '@shared/ui/label';
import { Switch } from '@shared/ui/switch';
import type { ImportOptions } from '@features/import/lib/import-options';

interface ImportOptionsPanelProps {
  options: ImportOptions;
  onChange: (patch: Partial<ImportOptions>) => void;
}

function OptionRow({
  id,
  checked,
  onCheckedChange,
  label,
  children,
}: {
  id: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={id} className="text-sm font-medium">
          {label}
        </Label>
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {children}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-help`}
        checked={checked}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

/** Switches for every kind of file; remembered for the next import. */
export function ImportOptionsPanel({ options, onChange }: ImportOptionsPanelProps) {
  return (
    <div className="space-y-4 rounded-lg border bg-muted/50 p-4">
      <OptionRow
        id="import-suggest-categories"
        checked={options.suggestCategories}
        onCheckedChange={(suggestCategories) => onChange({ suggestCategories })}
        label={<Trans>Suggest categories from past transactions</Trans>}
      >
        <Trans>
          Rows without a category in the file get the one you usually choose for that payee. You can
          change or remove each suggestion in the preview.
        </Trans>
      </OptionRow>
      <OptionRow
        id="import-mark-cleared"
        checked={options.markCleared}
        onCheckedChange={(markCleared) => onChange({ markCleared })}
        label={<Trans>Mark imported transactions as cleared</Trans>}
      >
        {options.markCleared ? (
          <Trans>Transactions you already entered that match a row are marked cleared too.</Trans>
        ) : (
          <Trans>
            New transactions and transfers are added uncleared. Transactions you already entered
            that match a row stay as they are, cleared or not.
          </Trans>
        )}
      </OptionRow>
    </div>
  );
}
