import { Trans, useLingui } from '@lingui/react/macro';
import { useMemo, useState } from 'react';
import { CalendarClock, Check, ChevronsUpDown } from 'lucide-react';
import { trackSettingChanged } from '@shared/lib/analytics/track';
import { saveSyncedPreference } from '@shared/lib/synced-state';
import { formatDate } from '@shared/lib/date-format';
import { getLocaleTag } from '@shared/i18n';
import {
  AUTO_TIME_ZONE,
  DATE_FORMAT_PREFERENCE_KEY,
  TIME_ZONE_PREFERENCE_KEY,
  deviceTimeZone,
  isDateFormatPreference,
  setDateFormatPreference,
  setTimeZonePreference,
  supportedTimeZones,
  today,
  useDatePreferences,
  type DateFormatPreference,
} from '@shared/lib/date-preferences';
import { cn } from '@shared/lib/utils';
import { Button } from '@shared/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@shared/ui/card';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@shared/ui/command';
import { Label } from '@shared/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';

const FORMAT_LABELS: Record<Exclude<DateFormatPreference, 'auto'>, string> = {
  'dd/MM/yyyy': 'DD/MM/YYYY',
  'MM/dd/yyyy': 'MM/DD/YYYY',
  'yyyy-MM-dd': 'YYYY-MM-DD',
  'dd.MM.yyyy': 'DD.MM.YYYY',
};

const FORMAT_ANALYTICS = {
  auto: 'auto',
  'dd/MM/yyyy': 'dmy',
  'MM/dd/yyyy': 'mdy',
  'yyyy-MM-dd': 'ymd',
  'dd.MM.yyyy': 'dmy_dot',
} as const;

/** "Pacific/Auckland" → "Pacific/Auckland (UTC+13:00)": the offset right now. */
function zoneLabel(zone: string, now: Date): string {
  try {
    const offset = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(now)
      .find((part) => part.type === 'timeZoneName')?.value;
    return offset ? `${zone.replace(/_/g, ' ')} (${offset.replace('GMT', 'UTC')})` : zone;
  } catch {
    return zone;
  }
}

/** Date format and time zone; personal, they follow the user like the language. */
export function DateTimeSettingsCard() {
  const { t } = useLingui();
  const { dateFormat, timeZone } = useDatePreferences();
  const [zoneOpen, setZoneOpen] = useState(false);
  const now = useMemo(() => new Date(), []);
  const zones = useMemo(
    () => supportedTimeZones().map((zone) => ({ zone, label: zoneLabel(zone, now) })),
    [now]
  );
  const device = deviceTimeZone();
  const sample = today();

  // What Automatic shows: the display language's own numeric date.
  const autoExample = new Intl.DateTimeFormat(getLocaleTag(), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(sample);
  const todayLabel = formatDate(sample, 'EEEE, MMM d, yyyy');

  const onFormatChange = (value: string) => {
    if (!isDateFormatPreference(value)) return;
    trackSettingChanged('date_format', FORMAT_ANALYTICS[value]);
    setDateFormatPreference(value);
    saveSyncedPreference(DATE_FORMAT_PREFERENCE_KEY, value);
  };

  const onZoneChange = (value: string) => {
    setZoneOpen(false);
    trackSettingChanged('time_zone', value === AUTO_TIME_ZONE ? 'auto' : 'custom');
    setTimeZonePreference(value);
    saveSyncedPreference(TIME_ZONE_PREFERENCE_KEY, value);
  };

  const deviceZone = zoneLabel(device, now);
  const zoneTitle =
    timeZone === AUTO_TIME_ZONE ? t`Automatic (${deviceZone})` : zoneLabel(timeZone, now);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Trans>
            <CalendarClock className="h-5 w-5" />
            Date and time zone
          </Trans>
        </CardTitle>
        <CardDescription>
          <Trans>Choose how dates look and which time zone decides what “today” is</Trans>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-0.5">
            <Label htmlFor="date-format">
              <Trans>Date format</Trans>
            </Label>
            <p className="text-sm text-muted-foreground">
              <Trans>
                Used for dates in lists and when you type a date. Automatic follows the display
                language.
              </Trans>
            </p>
          </div>
          <Select value={dateFormat} onValueChange={onFormatChange}>
            <SelectTrigger id="date-format" className="w-full sm:w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">
                <Trans context="date format">Automatic ({autoExample})</Trans>
              </SelectItem>
              {(Object.keys(FORMAT_LABELS) as (keyof typeof FORMAT_LABELS)[]).map((format) => (
                <SelectItem key={format} value={format}>
                  {FORMAT_LABELS[format]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-0.5">
            <Label htmlFor="time-zone">
              <Trans>Time zone</Trans>
            </Label>
            <p className="text-sm text-muted-foreground">
              <Trans>
                Decides today’s date for new transactions, the current month and what is due. In
                this time zone today is {todayLabel}. Dates you entered never move.
              </Trans>
            </p>
          </div>
          <Popover open={zoneOpen} onOpenChange={setZoneOpen}>
            <PopoverTrigger asChild>
              <Button
                id="time-zone"
                type="button"
                variant="outline"
                role="combobox"
                aria-expanded={zoneOpen}
                className="w-full justify-between font-normal sm:w-72"
              >
                <span className="truncate">{zoneTitle}</span>
                <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[320px] p-0" align="end">
              <Command>
                <CommandInput placeholder={t`Search time zones`} />
                <CommandList>
                  <CommandEmpty>
                    <Trans>No time zone found.</Trans>
                  </CommandEmpty>
                  <CommandGroup>
                    <CommandItem
                      value={`auto ${t`Automatic`} ${device}`}
                      onSelect={() => onZoneChange(AUTO_TIME_ZONE)}
                    >
                      <Check
                        className={cn(
                          'mr-2 h-4 w-4',
                          timeZone === AUTO_TIME_ZONE ? 'opacity-100' : 'opacity-0'
                        )}
                      />
                      <Trans context="time zone">Automatic (this device)</Trans>
                    </CommandItem>
                    {zones.map(({ zone, label }) => (
                      <CommandItem key={zone} value={label} onSelect={() => onZoneChange(zone)}>
                        <Check
                          className={cn(
                            'mr-2 h-4 w-4',
                            timeZone === zone ? 'opacity-100' : 'opacity-0'
                          )}
                        />
                        {label}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        </div>
      </CardContent>
    </Card>
  );
}
