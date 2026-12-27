import { useLingui } from '@lingui/react/macro';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { DropdownNavProps, DropdownProps, useDayPicker, type Matcher } from 'react-day-picker';

import { Button } from '@shared/ui/button';
import { Calendar } from '@shared/ui/calendar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import { today } from '@shared/lib/date-preferences';

interface MonthYearCalendarProps {
  selected?: Date | undefined;
  onSelect?: (date: Date | undefined) => void;
  className?: string;
  startMonth?: Date;
  endMonth?: Date;
  defaultMonth?: Date;
  disabled?: Matcher | Matcher[];
}

/** Month and year pickers between previous and next month buttons. */
function MonthNav({ children }: DropdownNavProps) {
  const { t } = useLingui();
  const { previousMonth, nextMonth, goToMonth } = useDayPicker();
  return (
    <div className="flex w-full items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-8 w-8 shrink-0"
        aria-label={t`Previous month`}
        disabled={!previousMonth}
        onClick={() => previousMonth && goToMonth(previousMonth)}
      >
        <ChevronLeft className="h-4 w-4" />
      </Button>
      <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-8 w-8 shrink-0"
        aria-label={t`Next month`}
        disabled={!nextMonth}
        onClick={() => nextMonth && goToMonth(nextMonth)}
      >
        <ChevronRight className="h-4 w-4" />
      </Button>
    </div>
  );
}

export function MonthYearCalendar({
  selected,
  onSelect,
  className = 'rounded-md border p-2',
  startMonth = new Date(new Date().getFullYear() - 50, 0),
  endMonth = new Date(new Date().getFullYear() + 50, 11),
  defaultMonth,
  disabled,
}: MonthYearCalendarProps) {
  const handleCalendarChange = (
    _value: string | number,
    _e: React.ChangeEventHandler<HTMLSelectElement>
  ) => {
    const _event = {
      target: {
        value: String(_value),
      },
    } as React.ChangeEvent<HTMLSelectElement>;
    _e(_event);
  };

  return (
    <Calendar
      mode="single"
      selected={selected}
      onSelect={onSelect}
      className={className}
      classNames={{
        month_caption: 'mx-0',
      }}
      captionLayout="dropdown"
      defaultMonth={defaultMonth || selected || today()}
      startMonth={startMonth}
      endMonth={endMonth}
      disabled={disabled}
      hideNavigation
      components={{
        DropdownNav: MonthNav,
        Dropdown: (props: DropdownProps) => {
          return (
            <Select
              value={String(props.value)}
              onValueChange={(value) => {
                if (props.onChange) {
                  handleCalendarChange(value, props.onChange);
                }
              }}
            >
              <SelectTrigger className="h-8 w-fit min-w-0 px-2 font-medium first:grow">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-[min(26rem,var(--radix-select-content-available-height))]">
                {props.options?.map((option) => (
                  <SelectItem
                    key={option.value}
                    value={String(option.value)}
                    disabled={option.disabled}
                  >
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          );
        },
      }}
    />
  );
}
