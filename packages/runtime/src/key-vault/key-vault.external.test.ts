import { afterEach, describe, expect, it, vi } from 'vitest';
import * as crypto from '../crypto';
import { KeyVault, ExternalKeyMismatchError } from './key-vault';
import { RuntimeCoordinator } from '../coordinator/runtime-coordinator';
import { createStorageMock } from '../__tests__/storage-mock';
import { FakeIndexedDBFactory } from '../__tests__/indexeddb-mock';
import { masterPasswordStore } from './master-password-store';
import { SPACE_KEY_STORAGE_PREFIX } from '../types/storage-keys';

vi.mock('../crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../crypto')>();
  return {
    ...actual,
    generateSpaceKey: vi.fn(actual.generateSpaceKey),
    wrapSpaceKeyWithMaster: vi.fn(actual.wrapSpaceKeyWithMaster),
    unwrapSpaceKeyWithMaster: vi.fn(actual.unwrapSpaceKeyWithMaster),
  };
});

const SPACE = 'local-core-space';
const KEY = new Uint8Array(32).fill(7);

function space(space_id: string, encrypted_space_key = '') {
  return {
    space_id,
    display_name: space_id,
    owner_user_id: 'u1',
    role: 'owner' as const,
    invitation_status: 'accepted' as const,
    encrypted_space_key,
    created_at: '2024-01-01',
  };
}

function createDb() {
  return {
    exec: vi.fn(),
    backup: vi.fn(async () => new Uint8Array([1, 2, 3])),
    restore: vi.fn(async () => undefined),
    close: vi.fn(),
    saveToOPFSPublic: vi.fn(async () => undefined),
    forceSave: vi.fn(async () => undefined),
  };
}

function createCoordinator() {
  const deps = {
    spaceKeySource: { spaceId: SPACE, key: KEY },
    getToken: vi.fn(async () => 'token'),
    checkApiHealth: vi.fn(async () => true),
    uploadBlob: vi.fn(async () => ({ version: 1 })),
    downloadBlob: vi.fn(async () => null),
    getProfile: vi.fn(async () => ({ primary_space_id: 'other-space' })),
    // The other space is owner-without-key (web path would generate) and one
    // carries a wrapped key (web path would unwrap): neither may be touched.
    listSpaces: vi.fn(async () => [
      space('other-space'),
      space(SPACE),
      space('wrapped-space', 'not-a-real-wrapped-key'),
    ]),
    uploadEncryptedKey: vi.fn(async () => undefined),
    cleanupStaleSpaceDatabases: vi.fn(async () => undefined),
    cleanupDatabaseFile: vi.fn(async () => undefined),
    createDatabase: vi.fn(async (_data?: Uint8Array, _opts?: unknown) => createDb()),
    executeOp: vi.fn(async () => ({ ok: true })),
    getUndoSpec: vi.fn(() => undefined),
    getInvalidatesForOp: vi.fn(() => undefined),
    isSelfHostable: false,
    isE2E: true,
    opfsSuffix: '_sas',
    runtimeLog: vi.fn(),
  };
  return { coordinator: new RuntimeCoordinator(deps), deps };
}

describe('KeyVault with an external space key', () => {
  const localStorageMock = createStorageMock();
  const sessionStorageMock = createStorageMock();

  function stubGlobals() {
    vi.stubGlobal('localStorage', localStorageMock as unknown as Storage);
    vi.stubGlobal('sessionStorage', sessionStorageMock as unknown as Storage);
    vi.stubGlobal('indexedDB', new FakeIndexedDBFactory() as unknown as IDBFactory);
  }

  afterEach(() => {
    (masterPasswordStore as unknown as { indexedDBStore: unknown }).indexedDBStore = null;
    localStorageMock.clear();
    sessionStorageMock.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('returns the injected key for the configured space and throws for another', async () => {
    const vault = new KeyVault({ externalKey: { spaceId: SPACE, key: KEY } });

    expect(vault.getSpaceKey(SPACE)).toBe(KEY);
    await expect(vault.ensureSpaceKey(SPACE, '', [])).resolves.toBe(KEY);
    expect(vault.exportSpaceKey(SPACE)).toBe(crypto.encodeSpaceKey(KEY));

    expect(() => vault.getSpaceKey('other-space')).toThrow(ExternalKeyMismatchError);
    await expect(vault.ensureSpaceKey('other-space', '', [space('other-space')])).rejects.toThrow(
      ExternalKeyMismatchError
    );
  });

  it('never calls uploadEncryptedKey or generates a key when spaceKeySource is set', async () => {
    stubGlobals();
    const { coordinator, deps } = createCoordinator();

    await coordinator.init();

    expect(coordinator.state).toBe('Ready');
    expect(coordinator.getActiveSpaceId()).toBe(SPACE);
    expect(deps.uploadEncryptedKey).not.toHaveBeenCalled();
    expect(crypto.generateSpaceKey).not.toHaveBeenCalled();
    expect(crypto.wrapSpaceKeyWithMaster).not.toHaveBeenCalled();
    expect(crypto.unwrapSpaceKeyWithMaster).not.toHaveBeenCalled();
    // Nothing persisted either.
    expect(sessionStorageMock.getItem(`${SPACE_KEY_STORAGE_PREFIX}${SPACE}`)).toBeNull();
    expect(localStorageMock.getItem(`${SPACE_KEY_STORAGE_PREFIX}${SPACE}`)).toBeNull();
  });

  it('activation does not require a master password when spaceKeySource is set', async () => {
    stubGlobals();
    const store = vi.spyOn(KeyVault.prototype, 'store');
    const resolve = vi.spyOn(KeyVault.prototype, 'resolveMasterPassword');
    const { coordinator, deps } = createCoordinator();

    await coordinator.init();

    expect(coordinator.state).toBe('Ready');
    expect(store).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(deps.createDatabase).toHaveBeenCalled();
    for (const [, opts] of deps.createDatabase.mock.calls) {
      expect(
        (opts as { localPersistence?: unknown } | undefined)?.localPersistence
      ).toBeUndefined();
    }
  });
});
