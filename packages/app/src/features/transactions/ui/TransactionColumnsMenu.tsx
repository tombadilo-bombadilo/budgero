import { Trans, useLingui } from '@lingui/react/macro';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from '@shared/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/ui/dropdown-menu';
import {
  sameColumnOrder,
  TRANSACTION_COLUMNS,
  type TransactionTableColumns,
} from '@features/transactions/lib/table-columns';

interface TransactionColumnsMenuProps {
  columns: TransactionTableColumns;
  onChange: (patch: Partial<TransactionTableColumns>) => void;
  /** Label column (on by default). */
  showLabelColumn: boolean;
  onToggleLabelColumn: () => void;
  /** Running balance column (off by default). */
  showBalanceColumn: boolean;
  onToggleBalanceColumn: () => void;
}

/**
 * Desktop register "Columns" menu: show or hide Payee, Memo, Label and the
 * running Balance, wrap long memos, and put moved columns back. Stays open between choices so several can be changed in one go.
 */
export function TransactionColumnsMenu({
  columns,
  onChange,
  showLabelColumn,
  onToggleLabelColumn,
  showBalanceColumn,
  onToggleBalanceColumn,
}: TransactionColumnsMenuProps) {
  const { t } = useLingui();
  const keepOpen = (event: Event) => event.preventDefault();
  const reordered = !sameColumnOrder(columns.order, TRANSACTION_COLUMNS);
  const changed =
    reordered ||
    !columns.showMemo ||
    !columns.showPayee ||
    columns.wrapMemo ||
    !showLabelColumn ||
    showBalanceColumn;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant={changed ? 'default' : 'outline'}
          size="sm"
          className="flex items-center gap-1.5 text-xs"
          title={t`Choose columns and memo wrapping`}
        >
          <SlidersHorizontal className="h-4 w-4" />
          <Trans>Columns</Trans>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          <Trans>Show columns</Trans>
        </DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={columns.showPayee}
          onCheckedChange={(checked) => onChange({ showPayee: checked === true })}
          onSelect={keepOpen}
        >
          <Trans>Payee</Trans>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={columns.showMemo}
          onCheckedChange={(checked) => onChange({ showMemo: checked === true })}
          onSelect={keepOpen}
        >
          <Trans>Memo</Trans>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={showLabelColumn}
          onCheckedChange={onToggleLabelColumn}
          onSelect={keepOpen}
        >
          <Trans>Label</Trans>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={showBalanceColumn}
          onCheckedChange={onToggleBalanceColumn}
          onSelect={keepOpen}
        >
          <Trans>Balance</Trans>
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={columns.wrapMemo}
          disabled={!columns.showMemo}
          onCheckedChange={(checked) => onChange({ wrapMemo: checked === true })}
          onSelect={keepOpen}
        >
          <Trans>Wrap long memos</Trans>
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <p className="px-2 py-1.5 text-xs text-muted-foreground">
          <Trans>Drag a column header in the table to move it.</Trans>
        </p>
        <DropdownMenuItem
          disabled={!reordered}
          onClick={() => onChange({ order: TRANSACTION_COLUMNS })}
          onSelect={keepOpen}
        >
          <Trans>Reset column order</Trans>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
