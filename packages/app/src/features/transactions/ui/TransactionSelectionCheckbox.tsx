import type React from 'react';
import { Checkbox } from '@shared/ui/checkbox';
import { cn } from '@shared/lib/utils';

export function TransactionSelectionCheckbox({
  className,
  fillCell = false,
  ...props
}: React.ComponentProps<typeof Checkbox> & {
  /** Extend the click target to the nearest positioned table cell. */
  fillCell?: boolean;
}) {
  return (
    // With fillCell the whole cell is the target, so the wrapper needn't be tall
    // (that would stop compact register rows from shrinking). On mobile cards,
    // keep the layout box compact and rely on the ::after hit area for easy taps.
    <div
      className={cn(
        'flex shrink-0 select-none items-center justify-center',
        fillCell ? 'size-8' : 'h-7 w-5'
      )}
    >
      <Checkbox
        {...props}
        className={cn(
          // The transparent extension belongs to the checkbox itself, preserving
          // pointer modifiers for Shift/Cmd/Ctrl selection across the full target.
          "cursor-pointer select-none after:absolute after:content-['']",
          fillCell
            ? 'static size-5 after:inset-0 [&_svg]:size-4'
            : 'relative size-[18px] after:left-1/2 after:top-1/2 after:h-10 after:w-9 after:-translate-x-1/2 after:-translate-y-1/2 [&_svg]:size-3.5',
          className
        )}
      />
    </div>
  );
}
