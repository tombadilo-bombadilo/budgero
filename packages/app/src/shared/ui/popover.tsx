'use client';

import * as React from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';

import { cn } from '@shared/lib/utils';
import { useSheetPickers } from '@shared/hooks/useSheetPickers';
import { BottomSheet, type BottomSheetVariant } from '@shared/ui/bottom-sheet';

interface PopoverOpenState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

/** Lets PopoverContent open the same popover as a bottom sheet on phones. */
const PopoverOpenContext = React.createContext<PopoverOpenState | null>(null);

function Popover({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : uncontrolledOpen;
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!controlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [controlled, onOpenChange]
  );
  const state = React.useMemo(() => ({ open, setOpen }), [open, setOpen]);
  return (
    <PopoverOpenContext.Provider value={state}>
      <PopoverPrimitive.Root data-slot="popover" open={open} onOpenChange={setOpen} {...props} />
    </PopoverOpenContext.Provider>
  );
}

function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

type PopoverContentProps = React.ComponentProps<typeof PopoverPrimitive.Content> & {
  modal?: boolean;
  /**
   * How the popover opens on phones and short touch screens: as a bottom
   * sheet that sits above the on-screen keyboard. `list` for pickers (fixed
   * height, no keyboard until the search box is tapped), `auto` for the rest,
   * `false` to stay a popover.
   */
  sheet?: BottomSheetVariant | false;
  /** Title at the top of the sheet. */
  sheetTitle?: React.ReactNode;
  /** Accessible name of a sheet without a title. */
  sheetLabel?: string;
};

function PopoverContent({
  className,
  align = 'center',
  sideOffset = 4,
  modal: _modal,
  sheet = 'auto',
  sheetTitle,
  sheetLabel,
  children,
  ...props
}: PopoverContentProps) {
  const sheets = useSheetPickers();
  const openState = React.useContext(PopoverOpenContext);
  if (sheets && sheet !== false && openState) {
    const {
      ref,
      onOpenAutoFocus,
      onCloseAutoFocus,
      onEscapeKeyDown,
      onPointerDownOutside,
      onInteractOutside,
      onFocusOutside,
    } = props;
    return (
      <BottomSheet
        ref={ref}
        open={openState.open}
        onOpenChange={openState.setOpen}
        variant={sheet}
        title={sheetTitle}
        label={sheetLabel}
        className={className}
        onOpenAutoFocus={onOpenAutoFocus}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={onEscapeKeyDown}
        onPointerDownOutside={onPointerDownOutside}
        onInteractOutside={onInteractOutside}
        onFocusOutside={onFocusOutside}
      >
        {children}
      </BottomSheet>
    );
  }
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'bg-popover/60 backdrop-blur-xl supports-[backdrop-filter]:bg-popover/40 text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 w-72 origin-(--radix-popover-content-transform-origin) rounded-md border p-4 shadow-md outline-hidden',
          className
        )}
        {...props}
      >
        {children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}

function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor };
