// Setup progress that survives a reload of the onboarding tab.
//
// Kept in sessionStorage: it lives only as long as the tab, so account names
// and balances typed during setup don't stay on the device after the tab is
// closed. The master password, the invite secret and YNAB sources (files,
// API snapshots) are never written: the password is typed again, and a YNAB
// source is picked again.

import { PATH_STEPS, type ActivePath, type OnboardingFormState } from './onboarding-data';

const KEY = 'budgero:onboarding-draft';
const VERSION = 1;

/** Fields that are safe and cheap to keep across a reload. */
const KEPT_FIELDS = [
  'startMode',
  'inviteCode',
  'inviteSpaceName',
  'currency',
  'budgetName',
  'accounts',
  'selectedCats',
  'heardSource',
  'heardOther',
] as const satisfies readonly (keyof OnboardingFormState)[];

type KeptField = (typeof KEPT_FIELDS)[number];
export type OnboardingDraftFields = Pick<OnboardingFormState, KeptField>;

export interface OnboardingDraft {
  /** 'intro' or 'from_demo': a draft from one flow never opens the other. */
  mode: string;
  /** User the draft belongs to, once known. */
  owner: string | null;
  /** Path the step index belongs to. */
  path: ActivePath;
  stepIndex: number;
  fields: OnboardingDraftFields;
}

interface StoredDraft extends OnboardingDraft {
  v: number;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function pickDraftFields(state: OnboardingFormState): OnboardingDraftFields {
  const fields = {} as Record<KeptField, unknown>;
  for (const key of KEPT_FIELDS) fields[key] = state[key];
  return fields as OnboardingDraftFields;
}

export function saveOnboardingDraft(draft: OnboardingDraft): void {
  try {
    storage()?.setItem(KEY, JSON.stringify({ v: VERSION, ...draft } satisfies StoredDraft));
  } catch {
    // Full or blocked storage: setup still works, it just won't survive a reload.
  }
}

export function loadOnboardingDraft(mode: string): OnboardingDraft | null {
  try {
    const raw = storage()?.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredDraft> | null;
    if (
      !parsed ||
      parsed.v !== VERSION ||
      parsed.mode !== mode ||
      typeof parsed.path !== 'string' ||
      !(parsed.path in PATH_STEPS) ||
      typeof parsed.stepIndex !== 'number' ||
      !Number.isInteger(parsed.stepIndex) ||
      parsed.stepIndex < 0 ||
      !parsed.fields ||
      typeof parsed.fields !== 'object' ||
      !Array.isArray(parsed.fields.accounts) ||
      !Array.isArray(parsed.fields.selectedCats)
    ) {
      return null;
    }
    return {
      mode: parsed.mode,
      owner: typeof parsed.owner === 'string' ? parsed.owner : null,
      path: parsed.path,
      stepIndex: parsed.stepIndex,
      fields: parsed.fields,
    };
  } catch {
    return null;
  }
}

export function clearOnboardingDraft(): void {
  try {
    storage()?.removeItem(KEY);
  } catch {
    // nothing stored then
  }
}

/**
 * The step to reopen on a path. Nothing past a step whose input was not kept:
 * the master password (never stored), a YNAB source (picked again) and an
 * invite code (checked again, it may have expired).
 */
export function resumeStepIndex(path: ActivePath, stepIndex: number): number {
  const ids = PATH_STEPS[path];
  let index = Math.min(Math.max(0, stepIndex), ids.length - 1);
  for (const gate of ['invite_code', 'ynab_import', 'password']) {
    const at = ids.indexOf(gate);
    if (at !== -1 && index > at) index = at;
  }
  return index;
}
