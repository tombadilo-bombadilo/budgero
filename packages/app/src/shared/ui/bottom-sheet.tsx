import { Trans, useLingui } from '@lingui/react/macro';
import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { XIcon } from 'lucide-react';

import { cn } from '@shared/lib/utils';
import { useBackToClose } from '@shared/hooks/useBackToClose';
import { useVisualViewportVars } from '@shared/hooks/useVisualViewportVars';

/**
 * `list`: a picker (search box and a long list). The sheet keeps one height
 * while you type, and the search box is not focused on open, so the keyboard
 * only opens when you tap it.
 * `auto`: anything else. The sheet is as tall as its content. It focuses its
 * first control that is not a text field, so the keyboard waits for a tap.
 */
export type BottomSheetVariant = 'list' | 'auto';

type DismissProps = Pick<
  React.ComponentProps<typeof DialogPrimitive.Content>,
  | 'onOpenAutoFocus'
  | 'onCloseAutoFocus'
  | 'onEscapeKeyDown'
  | 'onPointerDownOutside'
  | 'onInteractOutside'
  | 'onFocusOutside'
>;

export interface BottomSheetProps extends DismissProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  variant?: BottomSheetVariant;
  /** Shown at the top of the sheet; also its accessible name. */
  title?: React.ReactNode;
  /** Accessible name when there is no visible title. */
  label?: string;
  /** Classes for the body (the popover's own padding and layout). */
  className?: string;
  children: React.ReactNode;
  ref?: React.Ref<HTMLDivElement>;
}

const FOCUSABLE =
  'input:not([disabled]):not([type=hidden]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

function opensKeyboard(el: HTMLElement): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'color', 'file'].includes(
      el.type
    );
  }
  return el.isContentEditable === true;
}

const SHEET_FOLLOW =
  'transition-[top,height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none';

/** Body classes that undo popover sizing and make lists fill the sheet. */
const LIST_BODY =
  'flex min-h-0 flex-1 flex-col [&_[cmdk-root]]:min-h-0 [&_[cmdk-root]]:flex-1 [&_[cmdk-list]]:max-h-none [&_[cmdk-list]]:min-h-0 [&_[cmdk-list]]:flex-1';

/** Touch-sized rows and a 16px search box (smaller text makes iOS zoom in). */
const TOUCH_ROWS =
  '[&_.rdp-root]:mx-auto [&_[cmdk-item]]:min-h-11 [&_[cmdk-item]]:text-base [&_[cmdk-input]]:text-base [&_[data-slot=command-input-wrapper]]:h-12';

/**
 * A sheet fixed to the bottom of the visible screen. It sits above the
 * on-screen keyboard and follows it as it opens and closes, instead of a
 * popover that flips or slides under the keyboard. Back closes it.
 */
export function BottomSheet({
  open,
  onOpenChange,
  variant = 'auto',
  title,
  label,
  className,
  children,
  ref,
  onOpenAutoFocus,
  ...dismissProps
}: BottomSheetProps) {
  const { t } = useLingui();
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

  const bodyRef = React.useRef<HTMLDivElement | null>(null);
  const handleOpenAutoFocus = (event: Event) => {
    onOpenAutoFocus?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    // The keyboard only opens when a text field is tapped: focus the first
    // control that is not a text field (not the close button), else the sheet.
    const first =
      variant === 'list'
        ? null
        : Array.from(bodyRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).find(
            (el) => !opensKeyboard(el)
          );
    (first ?? panelRef.current)?.focus({ preventScroll: true });
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-slot="bottom-sheet-overlay"
          className="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/40"
        />
        {/* The visible part of the screen; the sheet sits at its bottom. */}
        <div
          className={cn(
            'pointer-events-none fixed inset-x-0 z-50 flex flex-col justify-end',
            'top-[var(--vv-top,0px)] h-[var(--vv-height,100dvh)]',
            SHEET_FOLLOW
          )}
        >
          <DialogPrimitive.Content
            ref={setPanelRef}
            data-slot="bottom-sheet"
            data-variant={variant}
            tabIndex={-1}
            aria-describedby={undefined}
            onOpenAutoFocus={handleOpenAutoFocus}
            {...dismissProps}
            className={cn(
              'bg-popover text-popover-foreground pointer-events-auto relative mx-auto flex w-full flex-col overflow-hidden rounded-t-2xl border border-b-0 shadow-lg outline-none sm:max-w-lg',
              'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-bottom data-[state=closed]:slide-out-to-bottom duration-200',
              'pb-[var(--vv-safe-bottom,env(safe-area-inset-bottom,0px))]',
              variant === 'list'
                ? // With the keyboard open the list gets every row it can.
                  'h-[calc(var(--vv-height,100dvh)*0.85)] [:root[data-keyboard-open]_&]:h-[calc(var(--vv-height,100dvh)-0.5rem)]'
                : 'max-h-[calc(var(--vv-height,100dvh)*0.9)]',
              SHEET_FOLLOW
            )}
          >
            <div className="flex shrink-0 items-center gap-2 px-4 pt-2">
              <div
                aria-hidden
                className="bg-muted-foreground/30 absolute left-1/2 top-2 h-1 w-9 -translate-x-1/2 rounded-full"
              />
              {title ? (
                <DialogPrimitive.Title className="mt-3 min-w-0 flex-1 truncate text-base font-semibold">
                  {title}
                </DialogPrimitive.Title>
              ) : (
                <DialogPrimitive.Title className="sr-only">
                  {label ?? t`Details`}
                </DialogPrimitive.Title>
              )}
              <DialogPrimitive.Close className="text-muted-foreground hover:text-foreground mt-3 ml-auto -mr-2 flex size-10 shrink-0 items-center justify-center rounded-full">
                <XIcon className="size-5" />
                <span className="sr-only">
                  <Trans>Close</Trans>
                </span>
              </DialogPrimitive.Close>
            </div>
            <div
              ref={bodyRef}
              className={cn(
                'min-h-0 overflow-y-auto overscroll-contain p-4',
                variant === 'list' ? LIST_BODY : 'flex-1',
                TOUCH_ROWS,
                className,
                // Popover sizing and chrome do not apply inside the sheet.
                'w-full max-w-none max-h-none rounded-none border-0 bg-transparent shadow-none backdrop-blur-none supports-[backdrop-filter]:bg-transparent',
                variant === 'list' && 'overflow-hidden'
              )}
            >
              {children}
            </div>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
