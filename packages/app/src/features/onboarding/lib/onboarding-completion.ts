import type { UpdateOnboardingInput } from '@entities/user/api/useAuth';

/**
 * Saving "onboarding completed" on the server. One failed request used to
 * lose it for good (status stayed `pending`, the "where did you hear about
 * us" answer was dropped). Now it is retried, and if it still fails it is
 * kept on the device and sent again at the next start (see StartupController).
 */
const PENDING_KEY_PREFIX = 'budgero_onboarding_pending_v1:';
const RETRY_DELAYS_MS = [1500, 4000];

export type OnboardingCompletion = Pick<UpdateOnboardingInput, 'where_heard_about'>;

function keyFor(userId: string): string {
  return `${PENDING_KEY_PREFIX}${userId}`;
}

export function readPendingOnboardingCompletion(
  userId: string | null | undefined
): OnboardingCompletion | null {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(keyFor(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OnboardingCompletion;
    return typeof parsed === 'object' && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

function writePending(userId: string, completion: OnboardingCompletion): void {
  try {
    localStorage.setItem(keyFor(userId), JSON.stringify(completion));
  } catch {
    /* storage blocked: the startup repair still sends a plain "completed" */
  }
}

export function clearPendingOnboardingCompletion(userId: string | null | undefined): void {
  if (!userId) return;
  try {
    localStorage.removeItem(keyFor(userId));
  } catch {
    /* no-op */
  }
}

/** The request body for a completion, with the kept answer if there is one. */
export function completionInput(completion: OnboardingCompletion | null): UpdateOnboardingInput {
  return {
    status: 'completed',
    snoozed_until: null,
    ...(typeof completion?.where_heard_about === 'string'
      ? { where_heard_about: completion.where_heard_about }
      : {}),
  };
}

/**
 * Send "onboarding completed", retrying twice. Returns whether the server has
 * it; when it does not, the completion is kept for the startup repair.
 */
export async function saveOnboardingCompletion(
  send: (input: UpdateOnboardingInput) => Promise<void>,
  userId: string | null | undefined,
  completion: OnboardingCompletion,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
): Promise<boolean> {
  if (userId) writePending(userId, completion);
  let lastError: unknown;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    if (attempt > 0) await wait(RETRY_DELAYS_MS[attempt - 1]!);
    try {
      await send(completionInput(completion));
      clearPendingOnboardingCompletion(userId);
      return true;
    } catch (error) {
      lastError = error;
    }
  }
  console.warn(
    '[Onboarding] Failed to mark onboarding completed; will retry at next start',
    lastError
  );
  return false;
}
