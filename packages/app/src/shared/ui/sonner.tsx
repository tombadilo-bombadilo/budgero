import { useEffect, useRef } from 'react';
import { useTheme } from 'next-themes';
import { Toaster as Sonner, ToasterProps, useSonner } from 'sonner';

import { useIsMobile } from '@shared/hooks/useIsMobile';
import { haptic } from '@shared/lib/haptics';
import { isNativeApp } from '@shared/lib/native/capacitor';

import { toasterPlacement } from './toaster-placement';

/** Android app: a short vibration when a success or error toast appears. */
function ToastHaptics() {
  const { toasts } = useSonner();
  const seen = useRef(new Set<string | number>());

  useEffect(() => {
    const live = new Set<string | number>();
    for (const toast of toasts) {
      live.add(toast.id);
      if (seen.current.has(toast.id)) continue;
      // A loading toast that later turns into success/error keeps its id, so
      // only mark it as seen once it has a final type.
      if (toast.type === 'success') haptic('success');
      else if (toast.type === 'error') haptic('error');
      else continue;
      seen.current.add(toast.id);
    }
    for (const id of seen.current) if (!live.has(id)) seen.current.delete(id);
  }, [toasts]);

  return null;
}

function Toaster({ ...props }: ToasterProps) {
  const { theme = 'system' } = useTheme();
  const isPhone = useIsMobile();

  return (
    <>
      {isNativeApp() ? <ToastHaptics /> : null}
      <Sonner
        theme={theme as ToasterProps['theme']}
        className="toaster group"
        style={
          {
            '--normal-bg': 'var(--popover)',
            '--normal-text': 'var(--popover-foreground)',
            '--normal-border': 'var(--border)',
          } as React.CSSProperties
        }
        {...toasterPlacement(isPhone)}
        {...props}
      />
    </>
  );
}

export { Toaster };
