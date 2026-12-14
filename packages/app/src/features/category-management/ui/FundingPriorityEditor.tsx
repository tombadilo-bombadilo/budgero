import { useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { isValidFundingPriority } from '@budgero/core/browser';
import { useGoalFundingSettings } from '@entities/budget/api/useGoalFundingSettings';
import { useUpdateFundingPriorities } from '@entities/category/api/useCategories';
import { Button } from '@shared/ui/button';
import { FundingPriorityInput } from './FundingPriorityInput';

interface Props {
  budgetId: number;
  categoryIds: number[];
  priority: number | null;
  compact?: boolean;
}

export function FundingPriorityEditor(props: Props) {
  const settings = useGoalFundingSettings(props.budgetId);
  return (
    <PriorityEditor
      key={JSON.stringify([
        props.budgetId,
        props.categoryIds,
        props.priority,
        settings.CategoryPriorityMode,
      ])}
      {...props}
      settings={settings}
    />
  );
}

function PriorityEditor({
  budgetId,
  categoryIds,
  priority,
  compact = false,
  settings,
}: Props & {
  settings: ReturnType<typeof useGoalFundingSettings>;
}) {
  const { t } = useLingui();

  const [value, setValue] = useState(priority === null ? '' : String(priority));
  const [error, setError] = useState('');
  const mutation = useUpdateFundingPriorities();
  const save = async (raw: string) => {
    const next = Number(raw);
    if (!isValidFundingPriority(next, settings.CategoryPriorityMode)) {
      setError(t`Enter a positive whole number.`);
      return;
    }
    setError('');
    try {
      await mutation.mutateAsync({ budgetId, categoryIds, priority: next });
    } catch (cause) {
      if (settings.CategoryPriorityMode === 'five-levels')
        setValue(priority === null ? '' : String(priority));
      setError(cause instanceof Error ? cause.message : t`Could not change funding priority.`);
    }
  };
  const applyButton =
    settings.CategoryPriorityMode === 'numeric' ? (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={compact ? 'h-7 px-2 text-xs' : undefined}
        disabled={!settings.isReady || mutation.isPending || !categoryIds.length}
        onClick={() => void save(value)}
      >
        {mutation.isPending ? t`Saving…` : t`Apply priority`}
      </Button>
    ) : null;

  return (
    <div
      role="presentation"
      className={compact ? 'space-y-1 min-w-0' : 'space-y-2 min-w-0'}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <FundingPriorityInput
        value={value}
        mode={settings.CategoryPriorityMode}
        disabled={!settings.isReady || mutation.isPending}
        compact={compact}
        trailing={compact ? applyButton : undefined}
        onChange={(next) => {
          setValue(next);
          if (settings.CategoryPriorityMode === 'five-levels') void save(next);
        }}
      />
      {!compact && applyButton}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
