import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type {
  AuthStartupSnapshot,
  BudgetStartupSnapshot,
  IntroStartupSnapshot,
  MasterPasswordStartupSnapshot,
  WorkspaceStartupSnapshot,
} from './hooks';
import StartupController from './StartupController';

const { mockSwitchWorkspaceAndSyncBudgetState, mockSetMasterPasswordStatus, mockUpdateOnboarding } =
  vi.hoisted(() => ({
    mockUpdateOnboarding: vi.fn(),
    mockSwitchWorkspaceAndSyncBudgetState: vi.fn(),
    mockSetMasterPasswordStatus: vi.fn(),
  }));

let runtimeState = 'Ready';
let runtimeInitialized = true;
let runtimeServicesReady = true;
let connectivity = { overall: false, apiReachable: false };
let authSnapshot: AuthStartupSnapshot;
let introSnapshot: IntroStartupSnapshot;
let masterPasswordSnapshot: MasterPasswordStartupSnapshot;
let workspaceSnapshot: WorkspaceStartupSnapshot;
let budgetSnapshot: BudgetStartupSnapshot;

const runtimeMock = {
  isInitialized: () => runtimeInitialized,
  servicesReady: () => runtimeServicesReady,
  state: () => runtimeState,
  init: vi.fn(),
  getActiveSpaceId: () => 'space-a',
  connectivityState: () => connectivity,
  waitForInitialSync: vi.fn(),
  processPushQueue: vi.fn(),
};

vi.mock('@shared/lib/crypto', () => ({
  MasterPasswordManager: {
    get: vi.fn().mockResolvedValue('test-master-password'),
  },
}));

vi.mock('./BackupReminderManager', () => ({
  default: () => null,
}));

vi.mock('./preload', () => ({
  hideStartupPreload: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@shared/runtime/runtime-provider', () => ({
  useRuntime: () => runtimeMock,
  useRuntimeState: () => runtimeState,
}));

vi.mock('@shared/runtime/budget-gate', () => ({
  getBudgetsQueryOptions: vi.fn(() => ({
    queryKey: ['budgets', 'space-a'],
    queryFn: async () => [],
    staleTime: 300000,
  })),
  switchWorkspaceAndSyncBudgetState: mockSwitchWorkspaceAndSyncBudgetState,
  syncBudgetStateFromRuntime: vi.fn(),
}));

vi.mock('@shared/api/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/api/api-client')>();
  return {
    ...actual,
    authApi: {
      ...actual.authApi,
      setMasterPasswordStatus: mockSetMasterPasswordStatus,
      updateOnboarding: mockUpdateOnboarding,
    },
  };
});

vi.mock('./hooks', () => ({
  useAuthStartupSnapshot: () => authSnapshot,
  useIntroStartupSnapshot: () => introSnapshot,
  useMasterPasswordStartupSnapshot: () => masterPasswordSnapshot,
  useWorkspaceStartupSnapshot: () => workspaceSnapshot,
  useBudgetStartupSnapshot: () => budgetSnapshot,
}));

vi.mock('./screens', () => ({
  StartupSplashScreen: ({ message }: { message?: { id: string } }) => (
    <div data-testid="startup-splash">{message?.id ?? 'splash'}</div>
  ),
  AccessBlockedScreen: () => <div data-testid="access-blocked-screen" />,
  IntroRequiredScreen: ({ acknowledgeIntro }: { acknowledgeIntro: () => void }) => (
    <div data-testid="intro-required-screen">
      <button type="button" onClick={acknowledgeIntro}>
        Complete onboarding
      </button>
    </div>
  ),
  MasterPasswordRequiredScreen: () => <div data-testid="master-password-screen" />,
  WorkspaceRequiredScreen: () => <div data-testid="workspace-required-screen" />,
  BudgetRequiredScreen: () => <div data-testid="budget-required-screen" />,
  BudgetBlockedScreen: ({
    alternativeWorkspaces,
    onSwitchWorkspace,
  }: {
    alternativeWorkspaces: { space_id: string; display_name: string }[];
    onSwitchWorkspace: (spaceId: string) => void;
  }) => (
    <div data-testid="budget-blocked-screen">
      {alternativeWorkspaces.map((workspace) => (
        <button
          key={workspace.space_id}
          type="button"
          onClick={() => onSwitchWorkspace(workspace.space_id)}
        >
          Switch {workspace.display_name}
        </button>
      ))}
    </div>
  ),
  StartupErrorScreen: ({ error }: { error: string }) => (
    <div data-testid="startup-error-screen">{error}</div>
  ),
  StartupSyncStatus: ({ phase, message }: { phase: string; message: string }) => (
    <div data-testid="sync-status" data-phase={phase}>
      {message}
    </div>
  ),
}));

function createAuthSnapshot(overrides: Partial<AuthStartupSnapshot> = {}): AuthStartupSnapshot {
  return {
    status: 'ready',
    user: undefined,
    accessStatus: null,
    canProceedOffline: false,
    ...overrides,
  };
}

function createIntroSnapshot(overrides: Partial<IntroStartupSnapshot> = {}): IntroStartupSnapshot {
  return {
    status: 'ready',
    acknowledgeIntro: () => {
      /* no-op */
    },
    ...overrides,
  };
}

function createMasterPasswordSnapshot(
  overrides: Partial<MasterPasswordStartupSnapshot> = {}
): MasterPasswordStartupSnapshot {
  return {
    status: 'ready',
    isOffline: false,
    isFirstTimeSetup: false,
    inputPassword: '',
    setInputPassword: () => {
      /* no-op */
    },
    confirmPassword: '',
    setConfirmPassword: () => {
      /* no-op */
    },
    error: '',
    setError: () => {
      /* no-op */
    },
    submit: async () => {
      /* no-op */
    },
    promptForReentry: () => {
      /* no-op */
    },
    showResetDialog: false,
    setShowResetDialog: () => {
      /* no-op */
    },
    resetConfirmation: '',
    setResetConfirmation: () => {
      /* no-op */
    },
    confirmReset: async () => {
      /* no-op */
    },
    isResetting: false,
    resetError: null,
    passwordChangedRemotely: false,
    biometricEnabled: false,
    isBiometricPending: false,
    unlockWithBiometric: async () => {
      /* no-op */
    },
    ...overrides,
  };
}

function createWorkspaceSnapshot(
  overrides: Partial<WorkspaceStartupSnapshot> = {}
): WorkspaceStartupSnapshot {
  return {
    status: 'ready',
    spacesQuery: {} as WorkspaceStartupSnapshot['spacesQuery'],
    accessibleSpaces: [],
    allowWorkspaceCreation: true,
    ...overrides,
  };
}

function createBudgetSnapshot(
  overrides: Partial<BudgetStartupSnapshot> = {}
): BudgetStartupSnapshot {
  return {
    status: 'ready',
    canManageBudgets: true,
    alternativeWorkspaces: [],
    workspaceName: null,
    ...overrides,
  };
}

function TestHarness({ path, queryClient }: { path: string; queryClient: QueryClient }) {
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<StartupController />}>
            <Route path="*" element={<div data-testid="app-route">App route</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderController(initialPath = '/dashboard', seed?: (queryClient: QueryClient) => void) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  seed?.(queryClient);

  return {
    queryClient,
    ...render(<TestHarness path={initialPath} queryClient={queryClient} />),
  };
}

describe('StartupController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtimeState = 'Ready';
    runtimeInitialized = true;
    runtimeServicesReady = true;
    connectivity = { overall: false, apiReachable: false };
    runtimeMock.init.mockResolvedValue(undefined);
    authSnapshot = createAuthSnapshot();
    introSnapshot = createIntroSnapshot();
    masterPasswordSnapshot = createMasterPasswordSnapshot();
    workspaceSnapshot = createWorkspaceSnapshot();
    budgetSnapshot = createBudgetSnapshot();
    mockSwitchWorkspaceAndSyncBudgetState.mockResolvedValue({
      selectedBudget: null,
      clearStoredDefault: false,
    });
  });

  it('shows the budget setup screen when the active workspace has zero budgets', async () => {
    budgetSnapshot = createBudgetSnapshot({ status: 'required' });

    renderController();

    expect(await screen.findByTestId('budget-required-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('app-route')).not.toBeInTheDocument();
  });

  it('renders the intended route once the budget gate becomes ready', async () => {
    budgetSnapshot = createBudgetSnapshot({ status: 'required' });
    const view = renderController('/reports/prebuilt');

    expect(await screen.findByTestId('budget-required-screen')).toBeInTheDocument();

    budgetSnapshot = createBudgetSnapshot({ status: 'ready' });
    view.rerender(<TestHarness path="/reports/prebuilt" queryClient={view.queryClient} />);

    await waitFor(() => {
      expect(screen.getByTestId('app-route')).toBeInTheDocument();
    });
  });

  it('marks the master password set on the server when a device reaches the app without the flag', async () => {
    mockSetMasterPasswordStatus.mockResolvedValue({ success: true, is_master_password_set: true });
    authSnapshot = createAuthSnapshot({
      user: { id: 'user-1', is_master_password_set: false } as AuthStartupSnapshot['user'],
    });
    renderController();

    await waitFor(() => {
      expect(mockSetMasterPasswordStatus).toHaveBeenCalledWith(true);
    });
    expect(mockSetMasterPasswordStatus).toHaveBeenCalledTimes(1);
  });

  it('marks onboarding completed on the server when a device past onboarding still has it pending', async () => {
    mockUpdateOnboarding.mockResolvedValue({});
    localStorage.setItem(
      'budgero_onboarding_pending_v1:user-1',
      JSON.stringify({ where_heard_about: 'reddit' })
    );
    authSnapshot = createAuthSnapshot({
      user: {
        id: 'user-1',
        is_master_password_set: true,
        onboarding_status: 'pending',
      } as AuthStartupSnapshot['user'],
    });
    renderController();

    await waitFor(() => {
      expect(mockUpdateOnboarding).toHaveBeenCalledWith({
        status: 'completed',
        snoozed_until: null,
        where_heard_about: 'reddit',
      });
    });
    await waitFor(() =>
      expect(localStorage.getItem('budgero_onboarding_pending_v1:user-1')).toBeNull()
    );
  });

  it('does not mark onboarding completed while the onboarding flow is still open', async () => {
    mockUpdateOnboarding.mockResolvedValue({});
    const acknowledgeIntro = vi.fn();
    introSnapshot = createIntroSnapshot({ status: 'intro_required', acknowledgeIntro });
    authSnapshot = createAuthSnapshot({
      user: {
        id: 'user-1',
        is_master_password_set: false,
        onboarding_status: 'pending',
      } as AuthStartupSnapshot['user'],
    });
    const view = renderController();
    expect(await screen.findByTestId('intro-required-screen')).toBeInTheDocument();

    // Setup records the master password as soon as it creates the workspace,
    // so the profile turns "past onboarding" before setup has finished (the
    // demo seed failed after this point on 2026-12-04, and the server still
    // said "completed").
    authSnapshot = createAuthSnapshot({
      user: {
        id: 'user-1',
        is_master_password_set: true,
        onboarding_status: 'pending',
      } as AuthStartupSnapshot['user'],
    });
    introSnapshot = createIntroSnapshot({ status: 'ready', acknowledgeIntro });
    view.rerender(<TestHarness path="/dashboard" queryClient={view.queryClient} />);
    expect(await screen.findByTestId('intro-required-screen')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockUpdateOnboarding).not.toHaveBeenCalled();

    // Setup finished: the repair may run again (on later starts too).
    fireEvent.click(screen.getByRole('button', { name: 'Complete onboarding' }));
    await waitFor(() => expect(mockUpdateOnboarding).toHaveBeenCalledTimes(1));
  });

  it('leaves a completed onboarding status alone', async () => {
    authSnapshot = createAuthSnapshot({
      user: {
        id: 'user-1',
        is_master_password_set: true,
        onboarding_status: 'completed',
      } as AuthStartupSnapshot['user'],
    });
    renderController();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockUpdateOnboarding).not.toHaveBeenCalled();
  });

  it('leaves the master password flag alone when the server already has it', async () => {
    authSnapshot = createAuthSnapshot({
      user: { id: 'user-1', is_master_password_set: true } as AuthStartupSnapshot['user'],
    });
    renderController();

    expect(await screen.findByTestId('app-route')).toBeInTheDocument();
    expect(mockSetMasterPasswordStatus).not.toHaveBeenCalled();
  });

  it('re-enters the budget setup screen after the app was already ready', async () => {
    const view = renderController();

    expect(await screen.findByTestId('app-route')).toBeInTheDocument();

    budgetSnapshot = createBudgetSnapshot({ status: 'required' });
    view.rerender(<TestHarness path="/dashboard" queryClient={view.queryClient} />);

    await waitFor(() => {
      expect(screen.getByTestId('budget-required-screen')).toBeInTheDocument();
    });
  });

  it('recovers to workspace setup when runtime reports there are no accepted spaces', async () => {
    runtimeInitialized = false;
    runtimeServicesReady = false;
    runtimeMock.init.mockRejectedValueOnce(
      new Error('No accepted budget spaces available for this account')
    );
    const view = renderController('/dashboard');
    const invalidateSpy = vi.spyOn(view.queryClient, 'invalidateQueries');

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ['budget-spaces'] })
      );
    });

    workspaceSnapshot = createWorkspaceSnapshot({ status: 'required', accessibleSpaces: [] });
    view.rerender(<TestHarness path="/dashboard" queryClient={view.queryClient} />);

    await waitFor(() => {
      expect(screen.getByTestId('workspace-required-screen')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('startup-error-screen')).not.toBeInTheDocument();
  });

  it('shows the blocked budget screen for non-owners and lets them switch workspaces', async () => {
    budgetSnapshot = createBudgetSnapshot({
      status: 'blocked',
      canManageBudgets: false,
      alternativeWorkspaces: [
        {
          space_id: 'space-b',
          display_name: 'Shared workspace',
          owner_user_id: 'owner-2',
          role: 'editor',
          invitation_status: 'accepted',
          encrypted_space_key: 'encrypted-key',
          is_accessible: true,
          access_reason: 'active',
          created_at: '2026-03-16T10:00:00.000Z',
          updated_at: '2026-03-16T10:00:00.000Z',
        },
      ],
    });

    renderController();

    const switchButton = await screen.findByRole('button', {
      name: 'Switch Shared workspace',
    });
    fireEvent.click(switchButton);

    await waitFor(() => {
      expect(mockSwitchWorkspaceAndSyncBudgetState).toHaveBeenCalledWith(
        expect.objectContaining({
          runtime: runtimeMock,
          spaceId: 'space-b',
        })
      );
    });
  });

  it('allows recovery routes through even when there is no accessible workspace', async () => {
    workspaceSnapshot = createWorkspaceSnapshot({ status: 'required', accessibleSpaces: [] });

    renderController('/settings/subscription');

    expect(await screen.findByTestId('app-route')).toBeInTheDocument();
    expect(screen.queryByTestId('workspace-required-screen')).not.toBeInTheDocument();
    expect(runtimeMock.init).not.toHaveBeenCalled();
  });

  it('hands the profile and space list it already loaded to the runtime', async () => {
    runtimeState = 'Idle';
    runtimeInitialized = false;
    runtimeServicesReady = false;
    const spaces = [{ space_id: 'space-a', invitation_status: 'accepted' }];

    renderController('/dashboard', (queryClient) => {
      queryClient.setQueryData(['profile'], { id: 'user-1', primary_space_id: 'space-a' });
      queryClient.setQueryData(['budget-spaces'], spaces);
    });

    await waitFor(() => expect(runtimeMock.init).toHaveBeenCalled());
    expect(runtimeMock.init).toHaveBeenCalledWith(
      expect.objectContaining({
        accountData: { profile: { primary_space_id: 'space-a' }, spaces },
      })
    );
  });

  it('lets the runtime load the account data itself when none is cached', async () => {
    runtimeState = 'Idle';
    runtimeInitialized = false;
    runtimeServicesReady = false;

    renderController('/dashboard');

    await waitFor(() => expect(runtimeMock.init).toHaveBeenCalled());
    expect(runtimeMock.init).toHaveBeenCalledWith(
      expect.objectContaining({ accountData: undefined })
    );
  });

  it('opens the workspace on a settings page loaded directly by someone with access', async () => {
    // A fresh page load: nothing is open yet.
    runtimeState = 'Idle';
    runtimeInitialized = false;
    runtimeServicesReady = false;
    authSnapshot = createAuthSnapshot({
      accessStatus: { isActive: true } as AuthStartupSnapshot['accessStatus'],
    });

    renderController('/settings/data');

    await waitFor(() => expect(runtimeMock.init).toHaveBeenCalled());
  });

  it('shows a settings page, not the budget setup, when the open workspace has no budget', async () => {
    authSnapshot = createAuthSnapshot({
      accessStatus: { isActive: true } as AuthStartupSnapshot['accessStatus'],
    });
    budgetSnapshot = createBudgetSnapshot({ status: 'required' });

    renderController('/settings/data');

    expect(await screen.findByTestId('app-route')).toBeInTheDocument();
    expect(screen.queryByTestId('budget-required-screen')).not.toBeInTheDocument();
  });

  it('allows /join through the startup guards so lapsed users can redeem invites', async () => {
    workspaceSnapshot = createWorkspaceSnapshot({ status: 'required', accessibleSpaces: [] });

    renderController('/join');

    expect(await screen.findByTestId('app-route')).toBeInTheDocument();
    expect(screen.queryByTestId('workspace-required-screen')).not.toBeInTheDocument();
    expect(runtimeMock.init).not.toHaveBeenCalled();
  });

  it('keeps new users on the onboarding flow when landing on /join before intro', async () => {
    introSnapshot = createIntroSnapshot({ status: 'intro_required' });

    renderController('/join');

    expect(await screen.findByTestId('intro-required-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('app-route')).not.toBeInTheDocument();
  });

  it('pins first-user onboarding across transient startup-state changes until explicit completion', async () => {
    const acknowledgeIntro = vi.fn();
    introSnapshot = createIntroSnapshot({ status: 'intro_required', acknowledgeIntro });
    const view = renderController();

    expect(await screen.findByTestId('intro-required-screen')).toBeInTheDocument();

    // Runtime initialization can clear/refetch auth queries while the YNAB
    // import is running. Neither that splash nor the subsequently-ready app
    // may replace the active onboarding tree.
    authSnapshot = createAuthSnapshot({ status: 'loading' });
    introSnapshot = createIntroSnapshot({ status: 'ready', acknowledgeIntro });
    view.rerender(<TestHarness path="/dashboard" queryClient={view.queryClient} />);
    expect(await screen.findByTestId('intro-required-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('startup-splash')).not.toBeInTheDocument();

    authSnapshot = createAuthSnapshot({ status: 'ready' });
    view.rerender(<TestHarness path="/dashboard" queryClient={view.queryClient} />);
    expect(await screen.findByTestId('intro-required-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('app-route')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Complete onboarding' }));

    expect(acknowledgeIntro).toHaveBeenCalledOnce();
    expect(await screen.findByTestId('app-route')).toBeInTheDocument();
  });

  it('clears the initial-sync toast when the runtime starts reconnecting mid-wait', async () => {
    connectivity = { overall: true, apiReachable: true };
    let finishFirstWait: (result: { synced: boolean }) => void = () => undefined;
    runtimeMock.waitForInitialSync
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirstWait = resolve;
          })
      )
      .mockResolvedValue({ synced: true });
    runtimeMock.processPushQueue.mockResolvedValue({ failed: 0 });
    const view = renderController();

    expect(await screen.findByTestId('sync-status')).toHaveTextContent('Finishing initial sync');

    // Ready -> Reconnecting on the first reconnect cancels the running wait.
    runtimeState = 'Reconnecting';
    view.rerender(<TestHarness path="/dashboard" queryClient={view.queryClient} />);
    finishFirstWait({ synced: true });

    await waitFor(() => {
      expect(screen.getByTestId('sync-status')).toHaveAttribute('data-phase', 'complete');
    });
  });
});
