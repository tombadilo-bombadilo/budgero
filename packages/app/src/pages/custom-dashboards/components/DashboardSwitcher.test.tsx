import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomDashboard } from '@budgero/core/browser';
import { toast } from 'sonner';
import { DashboardSwitcher } from './DashboardSwitcher';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const dashboard = (id: string, name: string): CustomDashboard => ({
  id,
  budgetId: 1,
  name,
  sortOrder: 0,
  filters: null,
  isHome: false,
  origin: null,
  createdAt: '',
  updatedAt: '',
});

describe('DashboardSwitcher', () => {
  beforeEach(() => vi.clearAllMocks());

  it('refuses a name another dashboard has, ignoring case', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn().mockResolvedValue(undefined);
    render(
      <DashboardSwitcher
        dashboards={[dashboard('a', 'My dashboard')]}
        activeDashboardId="a"
        onSelectDashboard={vi.fn()}
        onCreateDashboard={onCreate}
        onRenameDashboard={vi.fn()}
        onDeleteDashboard={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'New' }));
    const input = await screen.findByDisplayValue('My Dashboard');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('already exists'));
    expect(onCreate).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, 'Trips');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith('Trips'));
  });
});
