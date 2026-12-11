import type { ComponentType } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { toast } from 'sonner';
import { useUiStore } from '@shared/store/useUiStore';
import {
  getStoredDefaultBudgetId,
  setStoredDefaultBudgetId,
} from '@shared/runtime/workspace-preferences';
import { BudgetSwitcher } from '@features/budget-management/ui/BudgetSwitcher';
import { MobileTopBar } from './MobileTopBar';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  role: 'owner',
}));

vi.mock('react-router-dom', async (importActual) => ({
  ...(await importActual<object>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock('@shared/runtime/runtime-provider', () => ({
  useActiveSpace: () => ({ role: mocks.role }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@widgets/sync-status/ConnectivityStatus', () => ({ ConnectivityStatus: () => null }));
vi.mock('@features/page-guides', () => ({ PageGuideButton: () => null }));
vi.mock('@features/first-steps', () => ({ useShowFirstStepsMenuItems: () => [] }));

const budget = { ID: 7, Name: 'Home' };

vi.mock('@features/budget-management/ui/WorkspaceBudgetList', () => ({
  WorkspaceBudgetList: ({
    variant,
    onEditBudget,
    onCreateBudget,
  }: {
    variant: string;
    onEditBudget: (b: unknown) => void;
    onCreateBudget: () => void;
  }) => (
    <div data-testid="budget-list" data-variant={variant}>
      <button type="button" onClick={() => onEditBudget(budget)}>
        list-edit
      </button>
      <button type="button" onClick={() => onCreateBudget()}>
        list-create
      </button>
    </div>
  ),
}));
vi.mock('@features/budget-management/ui/EditBudgetForm', () => ({
  EditBudgetForm: ({
    budget: b,
    onUpdated,
    onError,
    onClose,
  }: {
    budget: { Name: string };
    onUpdated: () => void;
    onError: (e: string) => void;
    onClose: () => void;
  }) => (
    <div data-testid="edit-form">
      {b.Name}
      <button type="button" onClick={onUpdated}>
        form-updated
      </button>
      <button type="button" onClick={() => onError('Name taken')}>
        form-error
      </button>
      <button type="button" onClick={onClose}>
        form-close
      </button>
    </div>
  ),
}));
vi.mock('@features/budget-management/ui/DeleteBudgetButton', () => ({
  DeleteBudgetButton: ({ onDeleted }: { onDeleted: () => void }) => (
    <button type="button" onClick={onDeleted}>
      delete-done
    </button>
  ),
}));
function WizardMock({
  onCreated,
  onWideLayoutChange,
}: {
  onCreated: (id: number) => void;
  onWideLayoutChange: (wide: boolean) => void;
}) {
  return (
    <div data-testid="wizard">
      <button type="button" onClick={() => onWideLayoutChange(true)}>
        wizard-wide
      </button>
      <button
        type="button"
        onClick={() => {
          useUiStore.setState({ selectedBudget: { ID: 8, Name: 'New' } as never });
          onCreated(8);
        }}
      >
        wizard-created
      </button>
    </div>
  );
}
vi.mock('@features/budget-management/ui/BudgetWizard', () => ({ default: WizardMock }));
vi.mock('@features/budget-management', () => ({ default: WizardMock }));

class ResizeObserverMock {
  observe() {}

  unobserve() {}

  disconnect() {}
}

beforeAll(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: ResizeObserverMock,
  });
});

type Variant = {
  name: string;
  Component: ComponentType;
  openList: (user: ReturnType<typeof userEvent.setup>) => Promise<void>;
};

const VARIANTS: Variant[] = [
  { name: 'BudgetSwitcher', Component: BudgetSwitcher, openList: async () => {} },
  {
    name: 'MobileTopBar',
    Component: MobileTopBar,
    openList: async (user) => {
      await user.click(screen.getAllByRole('button')[0]);
      await screen.findByTestId('budget-list');
    },
  },
];

beforeEach(() => {
  mocks.navigate.mockReset();
  mocks.role = 'owner';
  vi.mocked(toast.success).mockReset();
  localStorage.clear();
  useUiStore.setState({ selectedBudget: { ID: 7, Name: 'Home' } as never });
});

describe.each(VARIANTS)('$name budget dialogs', ({ Component, openList }) => {
  async function setup() {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Component />
      </MemoryRouter>
    );
    await openList(user);
    return user;
  }

  it('opens Manage Budget for the chosen budget and closes it after an update', async () => {
    const user = await setup();
    await user.click(screen.getByRole('button', { name: 'list-edit' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Manage Budget');
    expect(dialog).toHaveTextContent('Edit or delete your budget');
    expect(screen.getByTestId('edit-form')).toHaveTextContent('Home');
    const update = screen.getByRole('button', { name: 'Update Budget' });
    expect(update).toHaveAttribute('type', 'submit');
    expect(update).toHaveAttribute('form', 'budget-form');

    await user.click(screen.getByRole('button', { name: 'form-error' }));
    expect(dialog).toHaveTextContent('Name taken');

    await user.click(screen.getByRole('button', { name: 'form-updated' }));
    await waitFor(() => expect(screen.queryByTestId('edit-form')).toBeNull());
  });

  it('closes Manage Budget from the form', async () => {
    const user = await setup();
    await user.click(screen.getByRole('button', { name: 'list-edit' }));
    await user.click(await screen.findByRole('button', { name: 'form-close' }));
    await waitFor(() => expect(screen.queryByTestId('edit-form')).toBeNull());
  });

  it('after a delete, forgets the default budget and goes home', async () => {
    setStoredDefaultBudgetId(7);
    const user = await setup();
    await user.click(screen.getByRole('button', { name: 'list-edit' }));
    await user.click(await screen.findByRole('button', { name: 'delete-done' }));
    expect(getStoredDefaultBudgetId()).toBeNull();
    expect(mocks.navigate).toHaveBeenCalledWith('/', { replace: true });
    await waitFor(() => expect(screen.queryByTestId('edit-form')).toBeNull());
  });

  it('creates a budget, announces it and goes home', async () => {
    const user = await setup();
    await user.click(screen.getByRole('button', { name: 'list-create' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Create New Budget');
    expect(dialog).toHaveTextContent('Set up a new budget to track your finances');
    expect(dialog.className).not.toContain('w-[95vw]');
    await user.click(screen.getByRole('button', { name: 'wizard-wide' }));
    expect(screen.getByRole('dialog').className).toContain('w-[95vw]');
    await user.click(screen.getByRole('button', { name: 'wizard-created' }));
    expect(toast.success).toHaveBeenCalledWith('Budget created', {
      description: 'Switched to "New".',
    });
    expect(mocks.navigate).toHaveBeenCalledWith('/', { replace: true });
    await waitFor(() => expect(screen.queryByTestId('wizard')).toBeNull());
  });

  it('keeps the create dialog open while a budget import runs', async () => {
    const user = await setup();
    await user.click(screen.getByRole('button', { name: 'list-create' }));
    await screen.findByTestId('wizard');
    useUiStore.setState({ isBudgetImporting: true });
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('wizard')).toBeInTheDocument();
    useUiStore.setState({ isBudgetImporting: false });
  });

  it('offers no dialogs to members who cannot manage budgets', async () => {
    mocks.role = 'member';
    const user = await setup();
    await user.click(screen.getByRole('button', { name: 'list-edit' }));
    await user.click(screen.getByRole('button', { name: 'list-create' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('MobileTopBar budget menu', () => {
  async function openMenu() {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <MobileTopBar />
      </MemoryRouter>
    );
    await user.click(screen.getAllByRole('button')[0]);
    await screen.findByTestId('budget-list');
    return user;
  }

  it('shows the popover list, and an edit closed from the form leaves it open', async () => {
    const user = await openMenu();
    expect(screen.getByTestId('budget-list')).toHaveAttribute('data-variant', 'popover');
    await user.click(screen.getByRole('button', { name: 'list-edit' }));
    await user.click(await screen.findByRole('button', { name: 'form-close' }));
    await waitFor(() => expect(screen.queryByTestId('edit-form')).toBeNull());
    expect(screen.getByTestId('budget-list')).toBeInTheDocument();
  });

  it.each(['form-updated', 'delete-done'])('closes the menu after %s', async (action) => {
    const user = await openMenu();
    await user.click(screen.getByRole('button', { name: 'list-edit' }));
    await user.click(await screen.findByRole('button', { name: action }));
    await waitFor(() => expect(screen.queryByTestId('budget-list')).toBeNull());
  });

  it('closes the menu after creating or cancelling a new budget', async () => {
    const user = await openMenu();
    await user.click(screen.getByRole('button', { name: 'list-create' }));
    await user.click(await screen.findByRole('button', { name: 'wizard-created' }));
    await waitFor(() => expect(screen.queryByTestId('budget-list')).toBeNull());

    await user.click(screen.getAllByRole('button')[0]);
    await user.click(await screen.findByRole('button', { name: 'list-create' }));
    await screen.findByTestId('wizard');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('budget-list')).toBeNull());
  });
});
