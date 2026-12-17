import { act, render } from '@testing-library/react';
import { toast } from 'sonner';

import { Toaster } from './sonner';
import { toasterPlacement } from './toaster-placement';

const { phone } = vi.hoisted(() => ({ phone: { value: false } }));

vi.mock('@shared/hooks/useIsMobile', () => ({
  useIsMobile: () => phone.value,
}));

describe('toasterPlacement', () => {
  it('keeps desktop toasts in the bottom right', () => {
    expect(toasterPlacement(false)).toEqual({ position: 'bottom-right' });
  });

  it('puts phone toasts at the top, below the status bar', () => {
    const placement = toasterPlacement(true);
    expect(placement.position).toBe('top-center');
    expect(placement.mobileOffset).toEqual({
      top: 'calc(env(safe-area-inset-top, 0px) + 16px)',
    });
    expect(placement.offset).toEqual(placement.mobileOffset);
  });
});

describe('Toaster', () => {
  afterEach(() => {
    phone.value = false;
    act(() => {
      toast.dismiss();
    });
  });

  async function showToast() {
    await act(async () => {
      toast('Saved');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it('shows toasts at the top on phones', async () => {
    phone.value = true;
    const { container } = render(<Toaster />);
    await showToast();
    const list = container.querySelector('[data-sonner-toaster]');
    expect(list?.getAttribute('data-y-position')).toBe('top');
    expect(list?.getAttribute('data-x-position')).toBe('center');
  });

  it('shows toasts in the bottom right on desktop', async () => {
    const { container } = render(<Toaster />);
    await showToast();
    const list = container.querySelector('[data-sonner-toaster]');
    expect(list?.getAttribute('data-y-position')).toBe('bottom');
    expect(list?.getAttribute('data-x-position')).toBe('right');
  });
});
