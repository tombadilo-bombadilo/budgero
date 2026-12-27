import { Trans, useLingui } from '@lingui/react/macro';
import { ArrowDownAZ } from 'lucide-react';
import { toast } from 'sonner';
import { useCategories, useReorderCategories } from '@entities/category/api/useCategories';
import { sortByName } from '@shared/lib/sort-by-name';
import { useUiStore } from '@shared/store/useUiStore';
import { Button } from '@shared/ui/button';

interface SortCategoriesButtonProps {
  groupId: number;
  onSorted: () => void;
}

/** Puts a group's categories in A–Z order once (hidden ones too); later drags still work. */
export function SortCategoriesButton({ groupId, onSorted }: SortCategoriesButtonProps) {
  const { t, i18n } = useLingui();
  const budgetId = useUiStore((state) => state.selectedBudget?.ID ?? 0);
  const { data: categories = [] } = useCategories(budgetId);
  const reorder = useReorderCategories();

  const inGroup = categories.filter((category) => category.CategoryGroupID === groupId);
  const sorted = sortByName(inGroup, i18n.locale);
  const isSorted = sorted.every((category, index) => category === inGroup[index]);

  const handleSort = async () => {
    try {
      await reorder.mutateAsync({
        categoryGroupId: groupId,
        orderedCategoryIds: sorted.map((category) => category.ID),
        budgetId,
      });
      onSorted();
    } catch {
      toast.error(t`Failed to save order`, { description: t`Please try again.` });
    }
  };

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="w-full justify-start gap-2"
      disabled={isSorted || reorder.isPending}
      onClick={() => void handleSort()}
    >
      <ArrowDownAZ className="h-4 w-4" />
      <Trans>Sort categories A–Z</Trans>
    </Button>
  );
}
