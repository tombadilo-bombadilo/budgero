import { useLingui } from '@lingui/react/macro';
import React from 'react';
import { Button } from '@shared/ui/button';
import { ChevronDown, ChevronUp } from 'lucide-react';

interface TransactionCardActionsProps {
  isExpanded: boolean;
  onToggleExpanded: () => void;
  /** Mobile Tight: smaller expand control so ledger rows stay short. */
  tight?: boolean;
}

export const TransactionCardActions = React.memo(function TransactionCardActions({
  isExpanded,
  onToggleExpanded,
  tight = false,
}: TransactionCardActionsProps) {
  const { t } = useLingui();

  return (
    <div className={tight ? 'flex' : 'flex flex-col gap-1'}>
      <Button
        variant="ghost"
        size="sm"
        onClick={onToggleExpanded}
        className={tight ? 'h-5 w-5 shrink-0 p-0' : 'h-6 w-6 p-0'}
        aria-label={isExpanded ? t`Collapse details` : t`Expand details`}
      >
        {isExpanded ? (
          <ChevronUp className={tight ? 'h-2.5 w-2.5' : 'h-3 w-3'} />
        ) : (
          <ChevronDown className={tight ? 'h-2.5 w-2.5' : 'h-3 w-3'} />
        )}
      </Button>
    </div>
  );
});
