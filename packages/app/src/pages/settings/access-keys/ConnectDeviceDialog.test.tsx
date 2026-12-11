import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import {
  decryptPairingBundle,
  derivePairingKeys,
  normalizePairingCode,
} from '@features/access-keys/lib/pairing';
import { ConnectDeviceDialog } from './ConnectDeviceDialog';

const SPACE_KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';

const { mockCreate, mockCreatePairing, mockRevoke, mockExportSpaceKey } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockCreatePairing: vi.fn(),
  mockRevoke: vi.fn(),
  mockExportSpaceKey: vi.fn(),
}));

vi.mock('@shared/runtime/runtime-provider', () => ({
  useRuntime: () => ({ exportSpaceKey: mockExportSpaceKey }),
  useActiveSpace: () => ({ space_id: 'space-1', display_name: 'Household' }),
}));

vi.mock('@shared/store/useUiStore', () => ({
  useUiStore: (select: (state: unknown) => unknown) =>
    select({ selectedBudget: { ID: 3, Name: 'Main budget' } }),
}));

vi.mock('@shared/api/api-client', () => ({
  accessKeysApi: {
    create: (request: unknown) => mockCreate(request),
    createPairing: (request: unknown) => mockCreatePairing(request),
    revoke: (id: string) => mockRevoke(id),
  },
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ConnectDeviceDialog open onOpenChange={vi.fn()} />
    </QueryClientProvider>
  );
}

describe('ConnectDeviceDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExportSpaceKey.mockReturnValue(SPACE_KEY);
    mockCreate.mockImplementation(
      (request: { name: string; rights: string; allowDestructive: boolean }) =>
        Promise.resolve({
          key: 'bgk_test',
          accessKey: {
            id: 'key-1',
            spaceId: 'space-1',
            createdAt: '2026-12-07T10:00:00Z',
            lastUsedAt: null,
            revokedAt: null,
            ...request,
          },
        })
    );
    mockCreatePairing.mockResolvedValue({ expiresAt: '2026-12-07T10:10:00Z' });
    mockRevoke.mockResolvedValue(undefined);
  });

  it('creates a key, uploads a bundle the shown code decrypts, and shows the code', async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: ' Laptop ' } });
    fireEvent.click(screen.getByLabelText('Read and write'));
    fireEvent.click(screen.getByLabelText('Allow deletes'));
    fireEvent.click(screen.getByRole('button', { name: 'Create code' }));

    const codeEl = await screen.findByTestId('pairing-code', {}, { timeout: 10000 });
    expect(codeEl.textContent).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    // jsdom is not my.budgero.app: the command names this server, like a self-host would need
    expect(
      screen.getByText(`npx budgero@latest connect --server ${window.location.origin}/api/v1`)
    ).toBeTruthy();
    expect(screen.getByText(/The code expires in (9:5\d|10:00)\./)).toBeTruthy();

    expect(mockCreate).toHaveBeenCalledWith({
      spaceId: 'space-1',
      name: 'Laptop',
      rights: 'write',
      allowDestructive: true,
    });
    const pairing = mockCreatePairing.mock.calls[0]![0] as {
      lookupId: string;
      ciphertext: string;
      accessKeyId: string;
    };
    expect(pairing.accessKeyId).toBe('key-1');

    const code = normalizePairingCode(codeEl.textContent ?? '')!;
    const keys = await derivePairingKeys(code);
    expect(pairing.lookupId).toBe(keys.lookupId);
    expect(await decryptPairingBundle(keys.encKey, pairing.ciphertext)).toEqual({
      v: 1,
      apiUrl: `${window.location.origin}/api/v1`,
      spaceId: 'space-1',
      spaceName: 'Household',
      budgetId: 3,
      budgetName: 'Main budget',
      accessKey: 'bgk_test',
      spaceKey: SPACE_KEY,
      rights: 'write',
      allowDestructive: true,
      keyName: 'Laptop',
    });
    expect(mockRevoke).not.toHaveBeenCalled();
  }, 20000);

  it('keeps deletes off for a read-only key', async () => {
    renderDialog();
    expect(screen.getByLabelText('Allow deletes')).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Server' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create code' }));
    await screen.findByTestId('pairing-code', {}, { timeout: 10000 });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ rights: 'read', allowDestructive: false })
    );
  }, 20000);

  it('revokes the new key when the pairing upload fails', async () => {
    mockCreatePairing.mockRejectedValue(new Error('boom'));
    renderDialog();
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Laptop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create code' }));
    await waitFor(() => expect(mockRevoke).toHaveBeenCalledWith('key-1'), { timeout: 10000 });
    expect(screen.queryByTestId('pairing-code')).toBeNull();
  }, 20000);

  it('does not create a key without the space key', async () => {
    mockExportSpaceKey.mockReturnValue(null);
    renderDialog();
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Laptop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create code' }));
    await waitFor(() => expect(mockExportSpaceKey).toHaveBeenCalled());
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
