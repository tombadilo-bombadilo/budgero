import { useLingui } from '@lingui/react/macro';
import React from 'react';
import { Button } from '@shared/ui/button';
import { ChevronDown } from 'lucide-react';

interface TransactionCardActionsProps {
  isExpanded: boolean;
  onToggleExpanded: () => void;
}

export const TransactionCardActions = React.memo(function TransactionCardActions({
  isExpanded,
  onToggleExpanded,
}: TransactionCardActionsProps) {
  const { t } = useLingui();

  return (
    <div className="flex flex-col gap-1">
      <Button
        variant="ghost"
        size="sm"
        onClick={onToggleExpanded}
        className="size-8 p-0 text-muted-foreground"
        aria-expanded={isExpanded}
        aria-label={isExpanded ? t`Collapse details` : t`Expand details`}
      >
        <ChevronDown
          className={`size-4 motion-safe:transition-transform motion-safe:duration-200 ${isExpanded ? 'rotate-180' : ''}`}
        />
      </Button>
    </div>
  );
});
