import { Trans, useLingui } from '@lingui/react/macro';
import { History, X } from 'lucide-react';
import { Button } from '@shared/ui/button';
import { SearchableCategorySelect } from '@features/category-management/ui/SearchableCategorySelect';
import type { PreviewRow } from '@features/import/model/types';

interface RowCategoryProps {
  row: PreviewRow;
  onChange: (index: number, categoryId: number | null) => void;
}

/** Where a row's category comes from when the file has none: a rule, or a suggestion to edit. */
export function RowCategory({ row, onChange }: RowCategoryProps) {
  const { t } = useLingui();
  const { category, input } = row;
  if (!category) return null;
  if (category.source === 'rule') {
    return (
      <p className="mt-1 text-xs text-muted-foreground" data-testid="import-rule-category">
        <Trans>
          {category.categoryName}, set by your rule “{category.ruleName}”
        </Trans>
      </p>
    );
  }
  return (
    <div className="mt-1 space-y-1" data-testid="import-suggested-category">
      <div className="flex items-center gap-1">
        <SearchableCategorySelect
          budgetId={input.budgetId}
          selectedCategoryId={category.categoryId}
          onCategorySelect={(categoryId) => onChange(input.index, categoryId)}
          // What the row gets when nothing is chosen.
          placeholder={input.inflow > 0 ? t`Income` : t`Uncategorized`}
          triggerClassName="h-8 w-[180px]"
          popoverContentClassName="w-[280px] max-w-[90vw]"
        />
        {category.categoryId !== null && (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0"
            aria-label={t`Remove category from row ${input.index + 1}`}
            onClick={() => onChange(input.index, null)}
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>
      {category.categoryId === category.suggestedId && (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/60 bg-amber-500/15 px-2 py-0.5 text-[0.6875rem] font-medium">
          <History className="h-3 w-3" aria-hidden />
          <Trans>Suggested from past transactions</Trans>
        </span>
      )}
    </div>
  );
}
