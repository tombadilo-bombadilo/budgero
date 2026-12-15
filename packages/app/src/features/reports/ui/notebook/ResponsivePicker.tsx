import type { ComponentProps, ReactNode } from 'react';
import { Popover, PopoverContent } from '@shared/ui/popover';
import { cn } from '@shared/lib/utils';

/** Room kept free under popovers: the phone's bottom navigation bar. */
const BOTTOM_BAR_CLEARANCE = 80;

/** Solid overlay background (the app's glass look lets the page bleed through). */
export const SOLID_OVERLAY = 'bg-popover supports-[backdrop-filter]:bg-popover backdrop-blur-none';

interface PickerState {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * A picker that is a popover next to its trigger on wide screens and a
 * bottom sheet on phones (PopoverContent does the switch). Use like Popover:
 * PopoverTrigger / PopoverAnchor inside, and PickerContent for the body.
 */
export function PickerRoot({
  open,
  onOpenChange,
  children,
}: PickerState & { children: ReactNode }) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {children}
    </Popover>
  );
}

export function PickerContent({
  className,
  title,
  children,
  ...props
}: ComponentProps<typeof PopoverContent> & {
  /** Title of the sheet on phones. */
  title: string;
}) {
  return (
    <PopoverContent
      sheetTitle={title}
      collisionPadding={{ top: 8, bottom: BOTTOM_BAR_CLEARANCE, left: 8, right: 8 }}
      className={cn(
        'max-h-(--radix-popover-content-available-height) overflow-y-auto',
        SOLID_OVERLAY,
        className
      )}
      {...props}
    >
      {children}
    </PopoverContent>
  );
}
