import { INITIAL_STATE } from './onboarding-data';
import {
  clearOnboardingDraft,
  loadOnboardingDraft,
  pickDraftFields,
  resumeStepIndex,
  saveOnboardingDraft,
} from './onboarding-draft';

beforeEach(() => sessionStorage.clear());

const state = {
  ...INITIAL_STATE,
  startMode: 'fresh' as const,
  password: 'hunter22',
  passwordConfirm: 'hunter22',
  joinSecret: 'join-secret',
};

describe('onboarding draft', () => {
  it('keeps the choices but never the password, invite secret or YNAB source', () => {
    const fields = pickDraftFields(state);
    expect(fields).not.toHaveProperty('password');
    expect(fields).not.toHaveProperty('passwordConfirm');
    expect(fields).not.toHaveProperty('joinSecret');
    expect(fields).not.toHaveProperty('ynabFile');
    expect(fields).not.toHaveProperty('ynabApiSnapshot');
    saveOnboardingDraft({ mode: 'intro', owner: 'u1', path: 'fresh', stepIndex: 3, fields });
    const raw = sessionStorage.getItem('budgero:onboarding-draft') ?? '';
    expect(raw).not.toContain('hunter22');
    expect(raw).not.toContain('join-secret');
    expect(loadOnboardingDraft('intro')).toMatchObject({
      owner: 'u1',
      path: 'fresh',
      stepIndex: 3,
    });
  });

  it('ignores a draft from the other flow, an unknown version or broken data', () => {
    const fields = pickDraftFields(state);
    saveOnboardingDraft({ mode: 'intro', owner: null, path: 'fresh', stepIndex: 1, fields });
    expect(loadOnboardingDraft('from_demo')).toBeNull();
    sessionStorage.setItem('budgero:onboarding-draft', '{"v":99}');
    expect(loadOnboardingDraft('intro')).toBeNull();
    sessionStorage.setItem('budgero:onboarding-draft', 'not json');
    expect(loadOnboardingDraft('intro')).toBeNull();
    clearOnboardingDraft();
    expect(loadOnboardingDraft('intro')).toBeNull();
  });

  it('reopens no later than a step whose input was not kept', () => {
    // fresh: start_mode, currency, accounts, categories, password, done
    expect(resumeStepIndex('fresh', 3)).toBe(3);
    expect(resumeStepIndex('fresh', 5)).toBe(4);
    // ynab: start_mode, ynab_import, password, done
    expect(resumeStepIndex('ynab', 3)).toBe(1);
    // join_code: start_mode, invite_code, password, done
    expect(resumeStepIndex('join_code', 2)).toBe(1);
    // from_demo has no password step
    expect(resumeStepIndex('from_demo', 3)).toBe(3);
    expect(resumeStepIndex('fresh', 99)).toBe(4);
  });
});
