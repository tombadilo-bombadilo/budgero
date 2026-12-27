import { Trans, useLingui } from '@lingui/react/macro';
import { trackSettingChanged } from '@shared/lib/analytics/track';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@shared/ui/card';
import { Label } from '@shared/ui/label';
import { ThemeSwitch } from '@shared/ui/theme-switch';
import { LanguageSwitch } from '@shared/ui/language-switch';
import { Separator } from '@shared/ui/separator';
import {
  Palette,
  Download,
  Home,
  Activity,
  Languages,
  List,
  PanelLeft,
  Table2,
  Type,
} from 'lucide-react';
import { TEXT_SIZE_SCALE, type TextSize } from '@shared/lib/text-size/text-size';
import { useIsMobile } from '@shared/hooks/useIsMobile';
import { Button } from '@shared/ui/button';
import { usePWA } from '@shared/hooks/usePWA';
import { isNativeApp } from '@shared/lib/native/capacitor';
import { RadioGroup, RadioGroupItem } from '@shared/ui/radio-group';
import { saveSyncedPreference } from '@shared/lib/synced-state/synced-preferences';
import {
  BUDGET_GOAL_BARS_PREFERENCE,
  useUiStore,
  type HomePageOption,
  type ClassicFontId,
} from '@shared/store/useUiStore';
import { Switch } from '@shared/ui/switch';
import {
  sidebarPinMinWidth,
  SIDEBAR_TABLET_BREAKPOINT as SIDEBAR_TABLET_WIDTH,
} from '@shared/ui/sidebar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import { useThemePreset } from '@shared/contexts/ThemePresetContext';
import { cn } from '@shared/lib/utils';
import { AccountOrderCard } from '@features/account-management/ui/AccountOrderCard';
import { SettingsPageHeader } from '@pages/settings/SettingsPageHeader';
import { DateTimeSettingsCard } from '@pages/settings/components/DateTimeSettingsCard';
import { KeypadLayoutSettingsCard } from '@pages/settings/components/KeypadLayoutSettingsCard';
import {
  useDialogBackgroundBlurPreference,
  useHideZeroAmountsPreference,
  useCompactTransactionRowsPreference,
  useInlineTransactionEntryPreference,
  usePlanningNumberAnimationsPreference,
  useSameDayTransactionOrderPreference,
  useShowTransactionTimePreference,
} from '@shared/hooks/useUserPreferences';

export default function AppearancePage() {
  const { t } = useLingui();
  const isMobile = useIsMobile();

  const { installApp, installSupport, installInstructions, canInstall } = usePWA();
  const homePage = useUiStore((state) => state.homePage);
  const setHomePage = useUiStore((state) => state.setHomePage);
  const classicFont = useUiStore((state) => state.classicFont);
  const setClassicFont = useUiStore((state) => state.setClassicFont);
  const showBudgetGoalBars = useUiStore((state) => state.showBudgetGoalBars);
  const setShowBudgetGoalBars = useUiStore((state) => state.setShowBudgetGoalBars);
  const { themeId } = useThemePreset();
  const textSize = useUiStore((state) => state.textSize);
  const setTextSize = useUiStore((state) => state.setTextSize);
  const sidebarPinned = useUiStore((state) => state.sidebarPinned);
  // Same threshold as the sidebar's own pin: the card only shows where pinning works.
  const pinMinWidth = sidebarPinMinWidth(TEXT_SIZE_SCALE[textSize]);
  const canPinSidebar = !useIsMobile(pinMinWidth);
  const setSidebarPinned = useUiStore((state) => state.setSidebarPinned);
  const {
    planningNumberAnimations,
    updatePlanningNumberAnimations,
    isUpdating: isUpdatingPlanningNumberAnimations,
  } = usePlanningNumberAnimationsPreference();
  const {
    dialogBackgroundBlur,
    updateDialogBackgroundBlur,
    isUpdating: isUpdatingDialogBackgroundBlur,
  } = useDialogBackgroundBlurPreference();
  const {
    hideZeroAmounts,
    updateHideZeroAmounts,
    isUpdating: isUpdatingHideZeroAmounts,
  } = useHideZeroAmountsPreference();
  const {
    inlineTransactionEntry,
    updateInlineTransactionEntry,
    isUpdating: isUpdatingInlineTransactionEntry,
  } = useInlineTransactionEntryPreference();
  const {
    compactTransactionRows,
    updateCompactTransactionRows,
    isUpdating: isUpdatingCompactTransactionRows,
  } = useCompactTransactionRowsPreference();
  const {
    sameDayTransactionOrder,
    updateSameDayTransactionOrder,
    isUpdating: isUpdatingSameDayTransactionOrder,
  } = useSameDayTransactionOrderPreference();
  const {
    showTransactionTime,
    updateShowTransactionTime,
    isUpdating: isUpdatingShowTransactionTime,
  } = useShowTransactionTimePreference();

  const handleHomePageChange = (value: string) => {
    const page = value as HomePageOption;
    setHomePage(page);
    trackSettingChanged('home_page', page);
  };

  const classicFontOptions: { id: ClassicFontId; label: string; sampleFamily: string }[] = [
    {
      id: 'fira-code',
      label: t`Fira Code`,
      sampleFamily:
        "'Fira Code', 'Fira Code Variable', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
    },
    {
      id: 'ibm-plex-mono',
      label: t`IBM Plex Mono`,
      sampleFamily:
        "'IBM Plex Mono', 'Fira Code', 'Fira Code Variable', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
    },
    {
      id: 'montserrat',
      label: t`Montserrat`,
      sampleFamily:
        "'Montserrat', 'Fira Code', 'Fira Code Variable', ui-sans-serif, system-ui, sans-serif",
    },
    {
      id: 'exo-2',
      label: t`Exo 2`,
      sampleFamily:
        "'Exo 2', 'Fira Code', 'Fira Code Variable', ui-sans-serif, system-ui, sans-serif",
    },
    {
      id: 'azeret',
      label: t`Azeret Mono`,
      sampleFamily:
        "'Azeret Mono', 'Fira Code', 'Fira Code Variable', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
    },
    {
      id: 'inter',
      label: t`Inter`,
      sampleFamily:
        "'Inter', 'Fira Code', 'Fira Code Variable', ui-sans-serif, system-ui, sans-serif",
    },
    {
      id: 'roboto',
      label: t`Roboto`,
      sampleFamily:
        "'Roboto', 'Fira Code', 'Fira Code Variable', ui-sans-serif, system-ui, sans-serif",
    },
    {
      id: 'poppins',
      label: t`Poppins`,
      sampleFamily:
        "'Poppins', 'Fira Code', 'Fira Code Variable', ui-sans-serif, system-ui, sans-serif",
    },
  ];

  const fontPreviewFamily = classicFontOptions.find(
    (option) => option.id === classicFont
  )?.sampleFamily;
  return (
    <div className="container max-w-4xl mx-auto p-4 sm:p-6 page-bottom space-y-6 sm:space-y-8">
      <SettingsPageHeader
        title={t`Appearance`}
        description={t`Customize how Budgero looks on your device`}
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Trans>
              <Languages className="h-5 w-5" />
              Language
            </Trans>
          </CardTitle>
          <CardDescription>
            <Trans>Choose the language Budgero uses on this device</Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="language">
                <Trans>Display language</Trans>
              </Label>
              <p className="text-sm text-muted-foreground">
                <Trans>
                  Currency and number formatting stay controlled by your budget settings.
                </Trans>
              </p>
            </div>
            <LanguageSwitch id="language" />
          </div>
        </CardContent>
      </Card>

      <DateTimeSettingsCard />

      <KeypadLayoutSettingsCard />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Trans>
              <Type className="h-5 w-5" />
              Text
            </Trans>
          </CardTitle>
          <CardDescription>
            <Trans>Make text easier to read on this device</Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="text-size">
                <Trans>Text size</Trans>
              </Label>
              <p className="text-sm text-muted-foreground">
                <Trans>
                  Scales text and the spacing around it across the app. Charts keep their size.
                </Trans>
              </p>
            </div>
            <Select
              value={textSize}
              onValueChange={(value) => {
                const size = value as TextSize;
                trackSettingChanged('text_size', size);
                setTextSize(size);
              }}
            >
              <SelectTrigger id="text-size" className="w-full sm:w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">
                  <Trans context="text size">Default</Trans>
                </SelectItem>
                <SelectItem value="large">
                  <Trans context="text size">Large</Trans>
                </SelectItem>
                <SelectItem value="larger">
                  <Trans context="text size">Larger</Trans>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Trans>
              <Palette className="h-5 w-5" />
              Theme Settings
            </Trans>
          </CardTitle>
          <CardDescription>
            <Trans>Choose your preferred color scheme</Trans>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="theme">
                <Trans>Color Theme</Trans>
              </Label>
              <p className="text-sm text-muted-foreground">
                <Trans>Select your preferred theme for the interface</Trans>
              </p>
            </div>
            <ThemeSwitch />
          </div>

          <Separator />

          {themeId === 'default' ? (
            <div className="space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-0.5">
                  <Label htmlFor="classic-font">
                    <Trans>Budgero Classic font</Trans>
                  </Label>
                  <p className="text-sm text-muted-foreground">
                    <Trans>Choose the typeface Budgero Classic should use across the app.</Trans>
                  </p>
                </div>
                <Select
                  value={classicFont}
                  onValueChange={(value) => setClassicFont(value as ClassicFontId)}
                >
                  <SelectTrigger id="classic-font" className="w-full sm:w-56">
                    <SelectValue placeholder={t`Choose a font`} />
                  </SelectTrigger>
                  <SelectContent>
                    {classicFontOptions.map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="rounded-md border border-dashed border-border/60 bg-muted/30 p-4">
                <p className="text-xs uppercase tracking-wide text-muted-foreground mb-2">
                  <Trans>Preview</Trans>
                </p>
                <p
                  className="text-base sm:text-lg font-medium"
                  style={fontPreviewFamily ? { fontFamily: fontPreviewFamily } : undefined}
                >
                  <Trans>Budgero helps budgets breathe easier.</Trans>
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-md border border-dashed border-border/60 bg-muted/30 p-4 text-sm text-muted-foreground">
              <Trans>
                Switch to the{' '}
                <span className="font-medium text-foreground">
                  <Trans>Budgero Classic</Trans>
                </span>{' '}
                theme to choose a custom font.
              </Trans>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Trans>
              <Activity className="h-5 w-5" />
              Motion
            </Trans>
          </CardTitle>
          <CardDescription>
            <Trans>Control interface animations and visual effects.</Trans>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="planning-number-animations">
                <Trans>Animate planning amounts</Trans>
              </Label>
              <p className="text-sm text-muted-foreground">
                <Trans>Animate amount changes on the Planning page.</Trans>
              </p>
            </div>
            <Switch
              id="planning-number-animations"
              checked={planningNumberAnimations}
              onCheckedChange={(checked) => {
                trackSettingChanged('number_animations', checked ? 'on' : 'off');
                updatePlanningNumberAnimations(checked);
              }}
              disabled={isUpdatingPlanningNumberAnimations}
            />
          </div>
          <Separator />
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="dialog-background-blur">
                <Trans>Blur behind dialogs</Trans>
              </Label>
              <p className="text-sm text-muted-foreground">
                <Trans>
                  Soften the page behind dialogs. Turn this off to keep account names and other
                  context sharp while a dialog is open.
                </Trans>
              </p>
            </div>
            <Switch
              id="dialog-background-blur"
              checked={dialogBackgroundBlur}
              onCheckedChange={(checked) => {
                trackSettingChanged('dialog_blur', checked ? 'on' : 'off');
                updateDialogBackgroundBlur(checked);
              }}
              disabled={isUpdatingDialogBackgroundBlur}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Trans>
              <List className="h-5 w-5" />
              Transactions
            </Trans>
          </CardTitle>
          <CardDescription>
            <Trans>Choose how transactions are added and how amounts are shown.</Trans>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="inline-transaction-entry">
                <Trans>Add transactions</Trans>
              </Label>
              <p className="text-sm text-muted-foreground">
                <Trans>
                  In a dialog, or in an inline row at the top of the account register (desktop).
                </Trans>
              </p>
            </div>
            <Select
              value={inlineTransactionEntry ? 'inline' : 'dialog'}
              onValueChange={(value) => {
                trackSettingChanged('inline_entry', value === 'inline' ? 'inline' : 'dialog');
                updateInlineTransactionEntry(value === 'inline');
              }}
              disabled={isUpdatingInlineTransactionEntry}
            >
              <SelectTrigger id="inline-transaction-entry" className="w-36 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="dialog">
                  <Trans>Dialog</Trans>
                </SelectItem>
                <SelectItem value="inline">
                  <Trans>Inline row</Trans>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Separator />
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="same-day-transaction-order">
                <Trans>Order within a day</Trans>
              </Label>
              <p className="text-sm text-muted-foreground">
                <Trans>
                  Newest entry first, or by amount: outflows first, then inflows, largest first.
                  Handy when clearing a busy day.
                </Trans>
              </p>
            </div>
            <Select
              value={sameDayTransactionOrder}
              onValueChange={(value) => {
                const order = value === 'amount' ? 'amount' : 'newest';
                trackSettingChanged('same_day_order', order);
                updateSameDayTransactionOrder(order);
              }}
              disabled={isUpdatingSameDayTransactionOrder}
            >
              <SelectTrigger id="same-day-transaction-order" className="w-36 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="newest">
                  <Trans>Newest first</Trans>
                </SelectItem>
                <SelectItem value="amount">
                  <Trans>By amount</Trans>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Separator />
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="show-transaction-time">
                <Trans>Show transaction times</Trans>
              </Label>
              <p className="text-sm text-muted-foreground">
                <Trans>
                  Show the optional time of day under the date in the register, and edit it there.
                  With newest first, a day is ordered by time; transactions without one come last.
                  Imports and bank sync keep times only while this is on, and need every device on
                  the latest version.
                </Trans>
              </p>
            </div>
            <Switch
              id="show-transaction-time"
              checked={showTransactionTime}
              onCheckedChange={(checked) => {
                trackSettingChanged('show_transaction_time', checked ? 'on' : 'off');
                updateShowTransactionTime(checked);
              }}
              disabled={isUpdatingShowTransactionTime}
            />
          </div>
          <Separator />
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="hide-zero-amounts">
                <Trans>Leave zero amounts empty</Trans>
              </Label>
              <p className="text-sm text-muted-foreground">
                <Trans>
                  Show an empty Inflow or Outflow cell instead of 0, so the amount that matters
                  stands out.
                </Trans>
              </p>
            </div>
            <Switch
              id="hide-zero-amounts"
              checked={hideZeroAmounts}
              onCheckedChange={(checked) => {
                trackSettingChanged('hide_zero_amounts', checked ? 'on' : 'off');
                updateHideZeroAmounts(checked);
              }}
              disabled={isUpdatingHideZeroAmounts}
            />
          </div>
        </CardContent>
      </Card>

      {canPinSidebar && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Trans>
                <PanelLeft className="h-5 w-5" />
                Sidebar
              </Trans>
            </CardTitle>
            <CardDescription>
              <Trans>Choose how the desktop sidebar behaves on narrower screens.</Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center justify-between gap-4">
              <div className="space-y-0.5">
                <Label htmlFor="sidebar-pinned">
                  <Trans>Keep the sidebar open</Trans>
                </Label>
                <p className="text-sm text-muted-foreground">
                  <Trans>
                    On screens narrower than {SIDEBAR_TABLET_WIDTH}px the sidebar slides out to give
                    pages more room. Turn this on to keep it pinned beside the page on screens from{' '}
                    {pinMinWidth}px wide. You can also use the pin next to the Budgero logo. Applies
                    to this device.
                  </Trans>
                </p>
              </div>
              <Switch
                id="sidebar-pinned"
                checked={sidebarPinned}
                onCheckedChange={(checked) => {
                  trackSettingChanged('sidebar_pinned', checked ? 'on' : 'off');
                  setSidebarPinned(checked);
                }}
              />
            </div>
          </CardContent>
        </Card>
      )}

      <AccountOrderCard />

      <Card className={cn(isMobile && 'hidden')}>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Trans>
              <Table2 className="h-5 w-5" />
              Tables
            </Trans>
          </CardTitle>
          <CardDescription>
            <Trans>Desktop table layout preferences for Planning and Transactions.</Trans>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="table-row-density">
                <Trans>Row density</Trans>
              </Label>
              <p className="text-sm text-muted-foreground">
                <Trans>
                  Compact rows fit more categories and transactions on screen (desktop).
                </Trans>
              </p>
            </div>
            <Select
              value={compactTransactionRows ? 'compact' : 'comfortable'}
              onValueChange={(value) => {
                const density = value === 'compact' ? 'compact' : 'comfortable';
                trackSettingChanged('transaction_row_density', density);
                trackSettingChanged('budget_row_density', density);
                updateCompactTransactionRows(value === 'compact');
              }}
              disabled={isUpdatingCompactTransactionRows}
            >
              <SelectTrigger id="table-row-density" className="w-36 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="compact">
                  <Trans>Compact</Trans>
                </SelectItem>
                <SelectItem value="comfortable">
                  <Trans>Comfortable</Trans>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="budget-goal-bars">
                <Trans>Goal progress bars</Trans>
              </Label>
              <p className="text-sm text-muted-foreground">
                <Trans>
                  Show a thin bar under each category with a goal in the Planning table. Phones
                  always show it.
                </Trans>
              </p>
            </div>
            <Switch
              id="budget-goal-bars"
              checked={showBudgetGoalBars}
              onCheckedChange={(checked) => {
                trackSettingChanged('budget_goal_bars', checked ? 'on' : 'off');
                setShowBudgetGoalBars(checked);
                saveSyncedPreference(BUDGET_GOAL_BARS_PREFERENCE, checked);
              }}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Trans>
              <Home className="h-5 w-5" />
              Default Home
            </Trans>
          </CardTitle>
          <CardDescription>
            <Trans>Select which page Budgero opens to by default.</Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <RadioGroup value={homePage} onValueChange={handleHomePageChange} className="grid gap-3">
            {(
              [
                {
                  value: 'dashboard',
                  label: t`Dashboard`,
                  description: t`At-a-glance overview of balances, spending, and goals.`,
                },
                {
                  value: 'planning',
                  label: t`Planning`,
                  description: t`Jump straight into the budgeting workspace to assign funds.`,
                },
                {
                  value: 'accounts',
                  label: t`All Accounts`,
                  description: t`Review account balances and transactions first.`,
                },
                {
                  value: 'analytics',
                  label: t`Analytics`,
                  description: t`Open the prebuilt reports for deeper insights.`,
                },
              ] satisfies { value: HomePageOption; label: string; description: string }[]
            ).map((option) => {
              const id = `home-page-${option.value}`;
              return (
                <div
                  key={option.value}
                  className="flex items-start gap-3 rounded-lg border border-border/70 px-3 py-2"
                >
                  <RadioGroupItem value={option.value} id={id} className="mt-1" />
                  <div className="space-y-1">
                    <Label htmlFor={id}>{option.label}</Label>
                    <p className="text-sm text-muted-foreground">{option.description}</p>
                  </div>
                </div>
              );
            })}
          </RadioGroup>
        </CardContent>
      </Card>

      {!isNativeApp() && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Trans>
                <Download className="h-5 w-5" />
                Install App
              </Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Install Budgero for an app-like experience and quick access from your home screen.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {installSupport === 'native' ? (
              <div className="flex justify-end">
                <Button onClick={installApp} disabled={!canInstall}>
                  <Trans>Install Budgero</Trans>
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  {installSupport === 'manual-ios'
                    ? t`Safari does not allow apps to trigger installation automatically. Follow these steps:`
                    : installSupport === 'manual-firefox'
                      ? t`Firefox does not expose the install prompt on desktop. Use the menu instructions below:`
                      : t`Your browser does not support the automatic install prompt. You can still try manual installation:`}
                </p>
                <pre className="rounded-md border border-border/70 bg-muted/40 p-3 text-sm text-muted-foreground whitespace-pre-wrap">
                  {installInstructions}
                </pre>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
