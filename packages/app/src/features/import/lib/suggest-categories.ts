import {
  categoryHistorySince,
  createCategorySuggester,
  type Services,
} from '@budgero/core/browser';
import type { PreviewRow } from '../model/types';

interface SuggestOptions {
  services: Pick<Services, 'payees' | 'rules' | 'categories'>;
  budgetId: number;
  budgetCurrency?: string;
  /** The file's mapped Category column. */
  categoryColumn?: string;
}

/** The row is added as a new transaction with the decisions made so far. */
export function isImportedAsNew(row: PreviewRow): boolean {
  return (
    row.input.valid &&
    row.decision !== 'skip' &&
    row.decision !== 'match' &&
    (row.duplicate.status === 'new' || row.decision === 'import')
  );
}

/**
 * Fills in where a row's category will come from when the file gives none:
 * a continuous rule that files it (rules run on every imported row and have
 * the last word), else a suggestion from past transactions. Rows with a
 * category in the file and transfers are left alone.
 */
export function withCategorySuggestions(
  rows: PreviewRow[],
  { services, budgetId, budgetCurrency, categoryColumn }: SuggestOptions
): PreviewRow[] {
  const open = rows.filter(
    (row) =>
      row.input.valid &&
      !row.transfer &&
      !row.otherSideExists &&
      !(categoryColumn && row.original[categoryColumn]?.trim())
  );
  if (open.length === 0) return rows;

  const ruled = services.rules.previewContinuousRules(
    budgetId,
    open.map(({ input }) => ({
      memo: input.memo.substring(0, 255),
      payee: input.payee,
      accountId: input.accountId,
      // Conditions compare budget currency, which is only known here for equal currencies.
      amount: input.currency === budgetCurrency ? input.inflow - input.outflow : null,
    }))
  );
  const suggest = createCategorySuggester(
    services.payees.getPayeeCategoryHistory(
      budgetId,
      categoryHistorySince(open.map((row) => row.input.date))
    )
  );
  const names = new Map(
    services.categories.getAllCategories(budgetId).map((category) => [category.ID, category.Name])
  );

  const found = new Map<number, PreviewRow['category']>();
  open.forEach(({ input }, i) => {
    const { payee, category } = ruled[i];
    if (category) {
      found.set(input.index, {
        source: 'rule',
        ruleName: category.ruleName,
        categoryName: names.get(category.categoryId) ?? '',
      });
      return;
    }
    // A rule may rename the payee: past transactions carry the new name.
    const suggestion = suggest({ ...input, payee });
    if (suggestion) {
      found.set(input.index, {
        source: 'history',
        suggestedId: suggestion.categoryId,
        categoryId: suggestion.categoryId,
      });
    }
  });
  return rows.map((row) => {
    const category = found.get(row.input.index);
    return category ? { ...row, category } : row;
  });
}

/** The category picked for the row in the preview, if any. */
export function pickedCategoryId(row: PreviewRow): number | null {
  return row.category?.source === 'history' ? row.category.categoryId : null;
}
