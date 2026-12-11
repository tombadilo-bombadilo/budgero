import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { BudgetRow } from '@features/budget-planning/lib/budget-transforms';
import { CategoryGroupRow } from './CategoryGroupRow';

vi.mock('./PlanningNumberAnimation', () => ({
  PlanningAnimatedNumber: ({ value }: { value: number }) => <span>{value}</span>,
}));
vi.mock('./GroupNameEditPopover', () => ({
  GroupNameEditPopover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('./AddCategoryButton', () => ({ AddCategoryButton: () => null }));
vi.mock('./GroupShareBadge', () => ({ GroupShareBadge: () => null }));
vi.mock('@features/budget-planning/lib/useFormatMaskedMilli', () => ({
  useFormatMaskedMilli: () => (n: number) => String(n),
}));

const groupItem = {
  id: 'g-1',
  name: 'Everyday',
  isGroup: true,
  categoryId: 1,
  categoryGroupId: 1,
  assigned: 1000,
  available: 500,
  activity: -500,
} as unknown as BudgetRow;

const localizer = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

function renderGroup(mobileLayout: 'cards' | 'compact' | 'table' | 'tight') {
  return render(
    <CategoryGroupRow
      item={groupItem}
      isCollapsed={false}
      onToggle={() => {}}
      onAddCategory={() => {}}
      onUpdateGroup={async () => {}}
      onDeleteGroup={async () => {}}
      globalLocalizer={localizer}
      mobileLayout={mobileLayout}
    />
  );
}

describe('CategoryGroupRow non-Tight regression', () => {
  it.each(['cards', 'compact', 'table'] as const)(
    'does not pin a sticky group chrome for %s',
    (layout) => {
      const { container } = renderGroup(layout);
      expect(container.querySelector('[data-budget-group-sticky]')).toBeNull();
      expect(screen.getByText('Everyday')).toBeVisible();
    }
  );

  it('pins sticky group chrome only for tight', () => {
    const { container } = renderGroup('tight');
    expect(container.querySelector('[data-budget-group-sticky]')).not.toBeNull();
  });
});
