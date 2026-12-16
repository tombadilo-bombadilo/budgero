import { Trans, useLingui } from '@lingui/react/macro';
import * as React from 'react';
import { format } from 'date-fns';
import { Calendar as CalendarIcon, BellRing, RefreshCw } from 'lucide-react';
import { Button } from '@shared/ui/button';
import { Field } from '@shared/ui/field';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import { MonthYearCalendar } from '@shared/ui/MonthYearCalendar';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import { Switch } from '@shared/ui/switch';
import { today } from '@shared/lib/date-preferences';
import {
  CUSTOM_FREQUENCY,
  INTERVAL_UNITS,
  MAX_INTERVAL_COUNT,
  frequencyOptions as buildFrequencyOptions,
  intervalUnitLabel,
  isPresetFrequency,
  parseFrequency,
  toFrequency,
  type RecurringEndMode,
  type RecurringFormSettings,
  type RecurringIntervalUnitValue,
} from './recurring-form';

interface RecurringOptionsSectionProps {
  firstOccurrence: Date | null;
  settings: RecurringFormSettings;
  onChange: (settings: RecurringFormSettings) => void;
}

export const RecurringOptionsSection = React.memo(function RecurringOptionsSection({
  firstOccurrence,
  settings,
  onChange,
}: RecurringOptionsSectionProps) {
  const { t } = useLingui();

  const [endDateOpen, setEndDateOpen] = React.useState(false);
  const frequencyOptions = React.useMemo(() => buildFrequencyOptions(), []);
  // Custom stays open once picked, even if the numbers match a preset, so the
  // row does not vanish while typing "2" on the way to "21".
  const [customOpen, setCustomOpen] = React.useState(() => !isPresetFrequency(settings.frequency));
  const showCustom = customOpen || !isPresetFrequency(settings.frequency);
  const custom = parseFrequency(settings.frequency);
  const [countText, setCountText] = React.useState(() => String(custom.count));
  React.useEffect(() => {
    // Keep the text in step when the cadence changes from outside the field
    // (a preset pick, a template load); leave an in-progress empty field alone.
    setCountText((current) =>
      Math.trunc(Number(current)) === custom.count ? current : String(custom.count)
    );
  }, [custom.count]);
  const selectedEndDate = React.useMemo(() => {
    if (!settings.endDate) return null;
    const [year, month, day] = settings.endDate.split('-').map(Number);
    return year && month && day ? new Date(year, month - 1, day) : null;
  }, [settings.endDate]);
  const minEndDate = firstOccurrence ?? today();

  const update = <K extends keyof RecurringFormSettings>(key: K, value: RecurringFormSettings[K]) =>
    onChange({ ...settings, [key]: value });

  return (
    <section
      className="mt-4 space-y-4 rounded-xl border border-primary/20 bg-primary/5 p-3 sm:p-4"
      data-testid="recurring-options"
    >
      <div className="flex items-start gap-3">
        <RefreshCw className="mt-0.5 h-4 w-4 text-primary" />
        <div>
          <p className="text-sm font-medium">
            <Trans>Recurring schedule</Trans>
          </p>
          <p className="text-xs text-muted-foreground">
            <Trans>The transaction date above is the first occurrence.</Trans>
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t`Cadence`} className="space-y-2">
          <Select
            value={showCustom ? CUSTOM_FREQUENCY : settings.frequency}
            onValueChange={(value) => {
              if (value === CUSTOM_FREQUENCY) {
                setCustomOpen(true);
                return;
              }
              setCustomOpen(false);
              update('frequency', value);
            }}
          >
            <SelectTrigger className="w-full min-w-0" data-testid="recurring-frequency-select">
              <SelectValue placeholder={t`Select cadence`} />
            </SelectTrigger>
            <SelectContent>
              {frequencyOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <Field label={t`Ends`} className="space-y-2">
          <Select
            value={settings.endMode}
            onValueChange={(value) => update('endMode', value as RecurringEndMode)}
          >
            <SelectTrigger className="w-full min-w-0" data-testid="recurring-end-mode-select">
              <SelectValue placeholder={t`Never`} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="never">
                <Trans>Never</Trans>
              </SelectItem>
              <SelectItem value="date">
                <Trans>On a date</Trans>
              </SelectItem>
              <SelectItem value="count">
                <Trans>After N occurrences</Trans>
              </SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>

      {showCustom && (
        <div className="space-y-2" data-testid="recurring-custom-cadence">
          <Label htmlFor="recurring-custom-count">
            <Trans>Repeat every</Trans>
          </Label>
          <div className="grid grid-cols-2 gap-3">
            <Input
              id="recurring-custom-count"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_INTERVAL_COUNT}
              step={1}
              value={countText}
              onChange={(event) => {
                const text = event.target.value;
                setCountText(text);
                const count = Math.trunc(Number(text));
                if (Number.isFinite(count) && count >= 1) {
                  update('frequency', toFrequency(custom.unit, count));
                }
              }}
              onBlur={() => setCountText(String(custom.count))}
              aria-label={t`Number of units between occurrences`}
              data-testid="recurring-custom-count-input"
            />
            <Select
              value={custom.unit}
              onValueChange={(value) =>
                update('frequency', toFrequency(value as RecurringIntervalUnitValue, custom.count))
              }
            >
              <SelectTrigger
                className="w-full min-w-0"
                aria-label={t`Unit`}
                data-testid="recurring-custom-unit-select"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INTERVAL_UNITS.map((unit) => (
                  <SelectItem key={unit} value={unit}>
                    {intervalUnitLabel(unit, custom.count)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {settings.endMode === 'date' && (
        <Field label={t`Last occurrence on or before`} className="space-y-2">
          <Popover open={endDateOpen} onOpenChange={setEndDateOpen}>
            <PopoverTrigger asChild>
              <Button type="button" variant="outline" className="w-full justify-start gap-2">
                <CalendarIcon className="h-4 w-4 opacity-70" />
                {selectedEndDate ? format(selectedEndDate, 'PPP') : t`Pick a date`}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              sheetTitle={<Trans>Date</Trans>}
              className="w-auto p-0"
              align="start"
              modal
            >
              <MonthYearCalendar
                selected={selectedEndDate ?? undefined}
                onSelect={(date) => {
                  if (!date) return;
                  update('endDate', format(date, 'yyyy-MM-dd'));
                  setEndDateOpen(false);
                }}
                defaultMonth={selectedEndDate ?? minEndDate}
                disabled={{ before: minEndDate }}
              />
            </PopoverContent>
          </Popover>
        </Field>
      )}

      {settings.endMode === 'count' && (
        <Field
          label={t`Number of occurrences`}
          hint={t`Includes occurrences already posted or skipped.`}
          className="space-y-2"
        >
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={settings.occurrenceCount}
            onChange={(event) => update('occurrenceCount', event.target.value)}
            placeholder={t`e.g. 12`}
            data-testid="recurring-occurrence-count-input"
          />
        </Field>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={t`Notify me`}
          hint={t`Days before the due date; use 0 for the same day.`}
          className="space-y-2"
        >
          <div className="relative">
            <BellRing className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              type="number"
              min={0}
              value={settings.notifyDaysBefore}
              onChange={(event) => update('notifyDaysBefore', event.target.value)}
              className="pl-9"
              data-testid="recurring-notify-days-input"
            />
          </div>
        </Field>

        <div className="space-y-2">
          <Label htmlFor="recurring-active">
            <Trans>Status</Trans>
          </Label>
          <div className="flex h-10 items-center gap-2 rounded-md border border-input px-3">
            <Switch
              id="recurring-active"
              checked={settings.active}
              onCheckedChange={(checked) => update('active', checked)}
            />
            <span className="text-sm text-muted-foreground">
              {settings.active ? t`Active` : t`Paused`}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
});
