import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openCreatedWorkspace } from './open-created-workspace';

const { switchWorkspaceAndSyncBudgetState } = vi.hoisted(() => ({
  switchWorkspaceAndSyncBudgetState: vi.fn(async () => undefined),
}));
vi.mock('@shared/runtime/budget-gate', () => ({ switchWorkspaceAndSyncBudgetState }));

function createRuntime(initialized: boolean) {
  return {
    isInitialized: () => initialized,
    refreshSpaces: vi.fn(async () => undefined),
    switchSpace: vi.fn(),
    services: vi.fn(),
    getActiveSpaceId: vi.fn(() => null),
  };
}
const queryClient = { setQueryData: vi.fn() };

describe('openCreatedWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens the new workspace in a runtime that is running with nothing open', async () => {
    const runtime = createRuntime(true);
    const order: string[] = [];
    runtime.refreshSpaces.mockImplementation(async () => {
      order.push('refresh');
    });
    switchWorkspaceAndSyncBudgetState.mockImplementation(async () => {
      order.push('switch');
    });

    await openCreatedWorkspace({ runtime: runtime as never, queryClient, spaceId: 'space-new' });

    // The runtime learns about the new workspace before it is asked to open it.
    expect(order).toEqual(['refresh', 'switch']);
    expect(switchWorkspaceAndSyncBudgetState).toHaveBeenCalledWith({
      runtime,
      queryClient,
      spaceId: 'space-new',
    });
  });

  it('leaves a runtime that has not started to the startup gates', async () => {
    const runtime = createRuntime(false);

    await openCreatedWorkspace({ runtime: runtime as never, queryClient, spaceId: 'space-new' });

    expect(runtime.refreshSpaces).not.toHaveBeenCalled();
    expect(switchWorkspaceAndSyncBudgetState).not.toHaveBeenCalled();
  });
});
