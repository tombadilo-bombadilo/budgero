import type { SpaceSummary } from '../types';
import type { SpaceRegistry } from '../space-registry';
import type { KeyVault } from '../key-vault';
import { checkAbort, errorMessage, isDecryptionError } from '../utils/diagnostics';
import { scopedLogger, type RuntimeLogFn } from '../logging';

// FROZEN STRING: the app's StartupController matches on this exact message
// (NO_ACCEPTED_SPACES_ERROR) to route to onboarding.
const NO_ACCEPTED_SPACES_MESSAGE = 'No accepted budget spaces available for this account';

/**
 * The account has no workspace it can open. An expected state, not a failure:
 * a new account, or one whose only workspace was just deleted (a cancelled
 * onboarding import removes its temporary workspace).
 */
export class NoAcceptedSpacesError extends Error {
  constructor() {
    super(NO_ACCEPTED_SPACES_MESSAGE);
    this.name = 'NoAcceptedSpacesError';
  }
}

/** No accepted space matches the target (e.g. an external key for a space the user cannot open). */
export class NoWorkspaceToActivateError extends Error {
  constructor() {
    super('No workspace available to activate');
    this.name = 'NoWorkspaceToActivateError';
  }
}

/** listSpaces failed and no cached space list exists: retryable. */
export class WorkspacesOfflineError extends Error {
  constructor(cause?: unknown) {
    super('Unable to load workspaces while offline.', { cause });
    this.name = 'WorkspacesOfflineError';
  }
}

export function isNoAcceptedSpacesError(error: unknown): boolean {
  return error instanceof NoAcceptedSpacesError;
}

interface SpaceCatalogServiceDeps {
  listSpaces?(): Promise<SpaceSummary[]>;
  getProfile?(): Promise<{ primary_space_id?: string } | null>;
  keyVault: KeyVault;
  spaceRegistry: SpaceRegistry;
  cleanupStaleSpaceDatabases?(spaceIds: string[], opts: { suffix: string }): Promise<void>;
  opfsSuffix?: string;
  log?: RuntimeLogFn;
}

/**
 * The profile and space list the caller loaded moments ago. Startup uses them
 * as they are instead of asking the server again.
 */
export interface LoadedAccountData {
  profile: { primary_space_id?: string | null } | null;
  spaces: SpaceSummary[];
}

interface PrepareInitialSpaceOptions {
  accountData?: LoadedAccountData;
  /** Called once, as soon as the space that will be opened is known. */
  onInitialSpaceResolved?(spaceId: string): void;
}

export class SpaceCatalogService {
  private readonly deps: SpaceCatalogServiceDeps;

  private readonly log: RuntimeLogFn;

  constructor(deps: SpaceCatalogServiceDeps) {
    this.deps = deps;
    this.log = deps.log ?? scopedLogger('SpaceCatalogService');
  }

  async prepareInitialSpace(
    masterPassword: string,
    signal: AbortSignal,
    options: PrepareInitialSpaceOptions = {}
  ): Promise<string> {
    const { accountData } = options;
    // The profile and the space list don't depend on each other: load both at
    // once, and skip the ones the caller already holds.
    const [profile, acceptedSpaces] = await Promise.all([
      accountData ? accountData.profile : this.loadProfile(),
      this.loadAcceptedSpaces('init', accountData?.spaces),
    ]);
    checkAbort(signal);

    // An external key opens exactly one space: provision and activate only that one.
    const { externalSpaceId } = this.deps.keyVault;
    const targetSpaces = externalSpaceId
      ? acceptedSpaces.filter((s) => s.space_id === externalSpaceId)
      : acceptedSpaces;

    const initialSpace = this.deps.spaceRegistry.resolveInitialSpace(
      targetSpaces,
      profile?.primary_space_id
    );
    // The space to open is known before its key is unwrapped: let the caller
    // start server work for it now instead of after the key derivation.
    if (initialSpace) options.onInitialSpaceResolved?.(initialSpace.space_id);

    await this.ensureSpaceKeys(targetSpaces, masterPassword);
    checkAbort(signal);

    await this.cleanupStaleDatabases(acceptedSpaces);

    if (!initialSpace) {
      throw new NoWorkspaceToActivateError();
    }
    return initialSpace.space_id;
  }

  async refreshSpaces(): Promise<{
    acceptedSpaces: SpaceSummary[];
    activeSpaceId: string | null;
    activeStillAvailable: boolean;
    fallbackSpaceId: string | null;
  }> {
    const acceptedSpaces = await this.loadAcceptedSpaces('refresh');
    const mp = this.deps.keyVault.getMasterPassword();

    if (mp) {
      for (const summary of acceptedSpaces) {
        try {
          await this.deps.keyVault.ensureSpaceKey(summary.space_id, mp, acceptedSpaces);
        } catch (error) {
          this.log('warn', 'Failed to ensure space key during refresh', {
            spaceId: summary.space_id,
            error: errorMessage(error),
            originalError: error,
          });
        }
      }
    }

    this.deps.keyVault.pruneKeys(acceptedSpaces.map((s) => s.space_id));

    const activeSpaceId = this.deps.spaceRegistry.getActiveSpaceId();
    const activeStillAvailable =
      !!activeSpaceId && acceptedSpaces.some((s) => s.space_id === activeSpaceId);
    if (activeStillAvailable) {
      this.deps.spaceRegistry.notifyActiveSpaceChange(activeSpaceId);
      return { acceptedSpaces, activeSpaceId, activeStillAvailable: true, fallbackSpaceId: null };
    }

    return {
      acceptedSpaces,
      activeSpaceId,
      activeStillAvailable: false,
      fallbackSpaceId: acceptedSpaces[0]?.space_id ?? null,
    };
  }

  private async loadProfile(): Promise<{ primary_space_id?: string } | null> {
    try {
      return (await this.deps.getProfile?.()) ?? null;
    } catch (error) {
      this.log('warn', 'Failed to load profile', {
        error: errorMessage(error),
        originalError: error,
      });
      return null;
    }
  }

  private async loadAcceptedSpaces(
    purpose: 'init' | 'refresh' = 'init',
    loaded?: SpaceSummary[]
  ): Promise<SpaceSummary[]> {
    let spaces: SpaceSummary[] = [];
    try {
      const apiSpaces = loaded ?? (await this.deps.listSpaces?.());
      spaces = Array.isArray(apiSpaces) ? apiSpaces : [];
    } catch (error) {
      this.log('warn', 'Failed to list spaces; attempting offline cache', {
        error: errorMessage(error),
        originalError: error,
      });
      const cached = this.deps.spaceRegistry.loadCachedSpaceSummaries();
      if (cached?.length) {
        spaces = cached;
      } else {
        throw new WorkspacesOfflineError(error);
      }
    }

    const acceptedSpaces = spaces.filter(
      (s) => s.invitation_status === 'accepted' && s.is_accessible !== false
    );
    if (!acceptedSpaces.length) {
      // A refresh right after the last workspace was deleted lands here on
      // purpose; only startup keeps reporting it.
      this.log(purpose === 'refresh' ? 'info' : 'warn', 'No accepted spaces found', {
        totalSpaces: spaces.length,
        statuses: spaces.map((s) => s.invitation_status),
      });
      throw new NoAcceptedSpacesError();
    }

    this.deps.spaceRegistry.setAvailableSpaces(acceptedSpaces);
    return acceptedSpaces;
  }

  private async ensureSpaceKeys(
    acceptedSpaces: SpaceSummary[],
    masterPassword: string
  ): Promise<void> {
    let provisioningError: unknown = null;
    for (const summary of acceptedSpaces) {
      try {
        await this.deps.keyVault.ensureSpaceKey(summary.space_id, masterPassword, acceptedSpaces);
      } catch (error) {
        if (isDecryptionError(error)) {
          provisioningError = error;
          break;
        }
        this.log('warn', 'Failed to provision space key', {
          spaceId: summary.space_id,
          error: errorMessage(error),
          originalError: error,
        });
      }
    }

    if (provisioningError) {
      throw new Error('Decryption failed: invalid master password or corrupted data', {
        cause: provisioningError,
      });
    }
  }

  private async cleanupStaleDatabases(acceptedSpaces: SpaceSummary[]): Promise<void> {
    try {
      await this.deps.cleanupStaleSpaceDatabases?.(
        acceptedSpaces.map((s) => s.space_id),
        { suffix: this.deps.opfsSuffix ?? '_sas' }
      );
    } catch {
      /* no-op */
    }
  }
}
