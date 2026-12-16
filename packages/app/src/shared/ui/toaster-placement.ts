import type { ToasterProps } from 'sonner';

/**
 * Phones: toasts at the top, below the status bar, so they never cover the
 * bottom navigation or the buttons of a bottom panel.
 */
const PHONE_TOP_OFFSET = 'calc(env(safe-area-inset-top, 0px) + 16px)';

export function toasterPlacement(
  isPhone: boolean
): Pick<ToasterProps, 'position' | 'offset' | 'mobileOffset'> {
  if (!isPhone) return { position: 'bottom-right' };
  return {
    position: 'top-center',
    offset: { top: PHONE_TOP_OFFSET },
    mobileOffset: { top: PHONE_TOP_OFFSET },
  };
}
