import { Trans } from '@lingui/react/macro';
import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { XIcon } from 'lucide-react';

import { Drawer as DrawerPrimitive } from 'vaul';

import { cn } from '@shared/lib/utils';
import { useDialogBackgroundBlurEnabled } from '@shared/contexts/DialogBackgroundBlurContext';
import { useSheetPickers } from '@shared/hooks/useSheetPickers';
import { BottomSheetPanel, SHEET_ROOT_PROPS } from '@shared/ui/bottom-sheet';

interface DialogSheetState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

/** Set when the dialog opens as a bottom sheet (phones and short touch screens). */
const DialogSheetContext = React.createContext<DialogSheetState | null>(null);

/**
 * A dialog: centred on wide screens, a bottom sheet on phones (swipe down,
 * tap outside or Back to close), like every other panel on the phone.
 */
function Dialog({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  modal,
  children,
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  const sheets = useSheetPickers();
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
  const sheetState = React.useMemo(() => ({ open, setOpen }), [open, setOpen]);

  if (sheets) {
    return (
      <DialogSheetContext.Provider value={sheetState}>
        <DrawerPrimitive.Root open={open} onOpenChange={setOpen} {...SHEET_ROOT_PROPS}>
          {children}
        </DrawerPrimitive.Root>
      </DialogSheetContext.Provider>
    );
  }
  return (
    <DialogPrimitive.Root data-slot="dialog" open={open} onOpenChange={setOpen} modal={modal}>
      {children}
    </DialogPrimitive.Root>
  );
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  const blurBackground = useDialogBackgroundBlurEnabled();
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/5 dark:bg-black/50',
        blurBackground && 'backdrop-blur-[4px]',
        className
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  fullHeightOnMobile,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean;
  fullHeightOnMobile?: boolean;
}) {
  const sheet = React.useContext(DialogSheetContext);
  if (sheet) {
    // Swipe down, tap outside or Back closes the sheet: no close button.
    const { ref, ...contentProps } = props;
    return (
      <BottomSheetPanel
        ref={ref}
        fullHeight={fullHeightOnMobile}
        open={sheet.open}
        onOpenChange={sheet.setOpen}
        data-slot="dialog-content"
        className={cn('grid grid-cols-1 gap-4 p-4', className)}
        {...contentProps}
      >
        {children}
      </BottomSheetPanel>
    );
  }
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          'bg-background/60 backdrop-blur-xl supports-[backdrop-filter]:bg-background/40 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid grid-cols-1 w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 sm:max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto overflow-x-hidden',
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="ring-offset-background focus:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">
              <Trans>Close</Trans>
            </span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex min-w-0 flex-col gap-2 text-center sm:text-left', className)}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-lg leading-none font-semibold', className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-muted-foreground text-sm', className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
