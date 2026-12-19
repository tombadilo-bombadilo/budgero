import { useLingui } from '@lingui/react/macro';
import * as React from 'react';
import { Drawer as DrawerPrimitive } from 'vaul';

import { cn } from '@shared/lib/utils';
import { opensKeyboard } from '@shared/lib/touch-focus-guard';
import { useBackToClose } from '@shared/hooks/useBackToClose';
import { useVisualViewportVars } from '@shared/hooks/useVisualViewportVars';

/**
 * `list`: a picker (search box and a long list). The sheet keeps one height
 * while you type, and the search box is not focused on open, so the keyboard
 * only opens when you tap it.
 * `auto`: anything else. The sheet is as tall as its content.
 */
export type BottomSheetVariant = 'list' | 'auto';

type ContentProps = Omit<
  React.ComponentProps<typeof DrawerPrimitive.Content>,
  'title' | 'children'
>;

export interface BottomSheetPanelProps extends ContentProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  variant?: BottomSheetVariant;
  fullHeight?: boolean;
  /** Shown at the top of the sheet; also its accessible name. */
  title?: React.ReactNode;
  /**
   * Accessible name when there is no visible title. Leave both out when the
   * children render their own Title (dialogs do).
   */
  label?: string;
  /** Classes for the body. */
  className?: string;
  children: React.ReactNode;
}

export type BottomSheetProps = BottomSheetPanelProps;

/** Smoothly lift a sheet above the in-app number pad without lagging behind OS keyboard resizes. */
const PAD_FOLLOW =
  'transition-[padding-bottom] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none';

/** Body classes that undo popover sizing and make lists fill the sheet. */
const LIST_BODY =
  'flex min-h-0 flex-1 flex-col [&_[cmdk-root]]:min-h-0 [&_[cmdk-root]]:flex-1 [&_[cmdk-list]]:max-h-none [&_[cmdk-list]]:min-h-0 [&_[cmdk-list]]:flex-1';

/** Touch-sized rows and a 16px search box (smaller text makes iOS zoom in). */
const TOUCH_ROWS =
  '[&_.rdp-root]:mx-auto [&_[cmdk-item]]:min-h-11 [&_[cmdk-item]]:text-base [&_[cmdk-input]]:text-base [&_[data-slot=command-input-wrapper]]:h-12';

/**
 * Popover and dialog sizing and chrome that do not apply inside the sheet. Width
 * is forced: some pickers pin their popover width with !w-[…] (a table cell's
 * category picker), which would otherwise leave the sheet half empty.
 */
const BODY_RESET =
  'static !w-full !min-w-0 !max-w-none max-w-none sm:max-w-none md:max-w-none lg:max-w-none xl:max-w-none h-auto sm:h-auto max-h-none sm:max-h-none mx-0 translate-x-0 translate-y-0 rounded-none border-0 bg-transparent shadow-none backdrop-blur-none supports-[backdrop-filter]:bg-transparent';

/** Same surface and grab bar as the number pad, so every panel looks alike. */
export const SHEET_SURFACE = 'bg-background text-foreground rounded-t-lg border-t';
export const SHEET_HANDLE =
  'bg-muted [[data-theme=paper]_&]:bg-primary mx-auto mt-4 h-2 w-[100px] shrink-0 rounded-full';

/** React events bubble through portals: keep a drag in this sheet away from the sheet under it. */
const stop = (event: React.SyntheticEvent) => event.stopPropagation();
export const SHEET_EVENT_FENCE = {
  onPointerDown: stop,
  onPointerMove: stop,
  onPointerUp: stop,
  onPointerOut: stop,
} as const;

// The keyboard can shrink the sheet after the browser has already scrolled
// to the tapped field. Observe the body through the whole resize animation.
function followFocusedField(body: HTMLDivElement | null) {
  if (!body || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(() => {
    const field = document.activeElement;
    if (!opensKeyboard(field) || !body.contains(field)) return;
    const bounds = body.getBoundingClientRect();
    const input = field.getBoundingClientRect();
    const header = body.querySelector('[data-transaction-form] > [data-slot="dialog-header"]');
    const top = (header?.getBoundingClientRect().bottom ?? bounds.top) + 12;
    const bottom = bounds.bottom - 12;
    if (input.bottom > bottom) body.scrollTop += input.bottom - bottom;
    else if (input.top < top && input.height <= bottom - top) body.scrollTop -= top - input.top;
  });
  observer.observe(body);
  return () => observer.disconnect();
}

/**
 * The sheet itself: overlay, grab bar and body, inside a vaul drawer root
 * (BottomSheet, or Dialog on phones). It sits at the bottom of the visible
 * screen, above the on-screen keyboard and the number pad, and follows them
 * as they open and close. Swipe down, tap outside or Back closes it.
 */
export function BottomSheetPanel({
  open,
  onOpenChange,
  variant = 'auto',
  fullHeight,
  title,
  label,
  className,
  children,
  ref,
  onOpenAutoFocus,
  ...contentProps
}: BottomSheetPanelProps) {
  useVisualViewportVars(open);
  useBackToClose(open, () => onOpenChange(false));
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const setPanelRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      panelRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) (ref as React.RefObject<HTMLDivElement | null>).current = node;
    },
    [ref]
  );

  const handleOpenAutoFocus = (event: Event) => {
    onOpenAutoFocus?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    // A control can open a tooltip or scroll the title away on focus.
    panelRef.current?.focus({ preventScroll: true });
  };

  return (
    <DrawerPrimitive.Portal>
      <DrawerPrimitive.Overlay
        data-slot="bottom-sheet-overlay"
        className="fixed inset-0 z-50 bg-black/40"
      />
      {/* The visible part of the screen; the sheet sits at its bottom. */}
      <div
        {...SHEET_EVENT_FENCE}
        className={cn(
          'pointer-events-none fixed inset-x-0 z-50 flex flex-col justify-end',
          'top-[var(--vv-top,0px)] h-[var(--vv-height,100dvh)] pb-[var(--calculator-sheet-height,0px)]',
          PAD_FOLLOW
        )}
      >
        <DrawerPrimitive.Content
          ref={setPanelRef}
          data-slot="bottom-sheet"
          data-variant={variant}
          tabIndex={-1}
          aria-describedby={undefined}
          onOpenAutoFocus={handleOpenAutoFocus}
          {...contentProps}
          className={cn(
            SHEET_SURFACE,
            'pointer-events-auto relative mx-auto flex min-h-0 w-full flex-col overflow-clip outline-none sm:max-w-lg sm:border-x sm:shadow-xl',
            'pb-[var(--vv-safe-bottom,env(safe-area-inset-bottom,0px))]',
            // Room left = the visible screen less the number pad when it is open
            // (it sits on top of sheets, like the keyboard). Percentage heights
            // track the wrapper's content box so OS keyboard resizes snap in the
            // same frame without flashing the backdrop or overriding Vaul's swipe
            // transform transition.
            fullHeight
              ? 'h-full max-h-full pt-[env(safe-area-inset-top,0px)]'
              : variant === 'list'
                ? // Stay at 85% of the full screen when closed, then smoothly shrink
                  // to fill all remaining room above the keyboard with zero jump.
                  'h-[min(85lvh,calc(100%-0.5rem))]'
                : 'max-h-[92%]'
          )}
        >
          <div aria-hidden className={SHEET_HANDLE} />
          <SheetTitle title={title} label={label} />
          <div
            ref={followFocusedField}
            data-sheet-body=""
            className={cn(
              'min-h-0 overflow-y-auto overscroll-contain p-4',
              variant === 'list' ? LIST_BODY : 'flex-1',
              TOUCH_ROWS,
              className,
              BODY_RESET,
              fullHeight && 'block scroll-pt-16 pt-0',
              variant === 'list' && 'overflow-hidden'
            )}
          >
            {children}
          </div>
        </DrawerPrimitive.Content>
      </div>
    </DrawerPrimitive.Portal>
  );
}

function SheetTitle({ title, label }: { title?: React.ReactNode; label?: string }) {
  const { t } = useLingui();
  if (title) {
    return (
      <DrawerPrimitive.Title className="min-w-0 truncate px-4 pt-3 text-center text-base font-semibold">
        {title}
      </DrawerPrimitive.Title>
    );
  }
  if (label === undefined) return null;
  return <DrawerPrimitive.Title className="sr-only">{label || t`Details`}</DrawerPrimitive.Title>;
}

/** Root options every sheet uses: the sheet follows the keyboard itself. */
export const SHEET_ROOT_PROPS = { repositionInputs: false, noBodyStyles: true } as const;

/**
 * A picker or popover shown as a sheet fixed to the bottom of the visible
 * screen, instead of a popover that flips or slides under the keyboard.
 */
export function BottomSheet({ open, onOpenChange, label, title, ...props }: BottomSheetProps) {
  return (
    <DrawerPrimitive.Root open={open} onOpenChange={onOpenChange} {...SHEET_ROOT_PROPS}>
      <BottomSheetPanel
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        label={title ? undefined : (label ?? '')}
        {...props}
      />
    </DrawerPrimitive.Root>
  );
}
