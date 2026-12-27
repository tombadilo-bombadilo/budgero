import { useUiStore } from '@shared/store/useUiStore';
import {
  budgetGoalBarsPreference,
  budgetTargetColumnPreference,
  dateFormatPreference,
  keypadLayoutPreference,
  languagePreference,
  timeZonePreference,
} from './personal-preferences';

const saved = vi.hoisted(() => [] as [string, unknown][]);
vi.mock('@shared/lib/synced-state/synced-preferences', async (original) => ({
  ...(await original<object>()),
  saveSyncedPreference: (key: string, value: unknown) => saved.push([key, value]),
}));

beforeEach(() => {
  localStorage.clear();
  saved.length = 0;
  useUiStore.setState({ showBudgetTargetColumn: false });
});

it('tells a default target column from one the user set, and syncs only user toggles', () => {
  expect(budgetTargetColumnPreference.readLocal()).toEqual({ value: false, explicit: false });
  useUiStore.getState().toggleBudgetTargetColumn();
  useUiStore.getState().toggleBudgetTargetColumn();
  // Turned off by the user is still a choice: cached as '0', not removed.
  expect(localStorage.getItem('budgero:budget-target-column')).toBe('0');
  expect(budgetTargetColumnPreference.readLocal()).toEqual({ value: false, explicit: true });
  expect(saved).toEqual([
    ['budgetTargetColumn', true],
    ['budgetTargetColumn', false],
  ]);

  void budgetTargetColumnPreference.apply(true);
  expect(useUiStore.getState().showBudgetTargetColumn).toBe(true);
  expect(localStorage.getItem('budgero:budget-target-column')).toBe('1');
  expect(saved).toHaveLength(2);
});

it('goal bars are off until the user turns them on; a synced value is cached', () => {
  expect(budgetGoalBarsPreference.readLocal()).toEqual({ value: false, explicit: false });
  void budgetGoalBarsPreference.apply(true);
  expect(useUiStore.getState().showBudgetGoalBars).toBe(true);
  expect(budgetGoalBarsPreference.readLocal()).toEqual({ value: true, explicit: true });
  expect(saved).toHaveLength(0);
});

it('treats only a language picked in settings as explicit', () => {
  expect(languagePreference.readLocal().explicit).toBe(false);
  localStorage.setItem('budgero_locale_v1', 'de');
  expect(languagePreference.readLocal()).toEqual({ value: 'de', explicit: true });
  expect(languagePreference.isValid('xx')).toBe(false);
});

it('syncs date format and time zone only when picked on this device', async () => {
  const { setDateFormatPreference, setTimeZonePreference } =
    await import('@shared/lib/date-preferences');
  setDateFormatPreference('auto');
  setTimeZonePreference('auto');
  localStorage.clear();
  expect(dateFormatPreference.readLocal()).toEqual({ value: 'auto', explicit: false });
  expect(timeZonePreference.readLocal()).toEqual({ value: 'auto', explicit: false });

  // A value from another device is applied and cached, never written back.
  await dateFormatPreference.apply('dd/MM/yyyy');
  await timeZonePreference.apply('Pacific/Auckland');
  expect(dateFormatPreference.readLocal()).toEqual({ value: 'dd/MM/yyyy', explicit: true });
  expect(timeZonePreference.readLocal()).toEqual({ value: 'Pacific/Auckland', explicit: true });
  expect(saved).toEqual([]);

  expect(dateFormatPreference.isValid('dd-mm')).toBe(false);
  expect(timeZonePreference.isValid('Nowhere/Land')).toBe(false);
  setTimeZonePreference('auto');
});

it('caches a synced keypad layout and treats only a stored one as explicit', () => {
  useUiStore.setState({ keypadLayout: 'calculator' });
  expect(keypadLayoutPreference.readLocal()).toEqual({ value: 'calculator', explicit: false });
  expect(keypadLayoutPreference.isValid('phone')).toBe(true);
  expect(keypadLayoutPreference.isValid('dial')).toBe(false);

  void keypadLayoutPreference.apply('phone');
  expect(useUiStore.getState().keypadLayout).toBe('phone');
  expect(localStorage.getItem('budgero:keypad-layout')).toBe('phone');
  expect(keypadLayoutPreference.readLocal()).toEqual({ value: 'phone', explicit: true });
  // Applying a synced value never writes it back up.
  expect(saved).toHaveLength(0);
  useUiStore.setState({ keypadLayout: 'calculator' });
});
