import { afterEach, describe, expect, it, vi } from 'vitest';

import { setNativeStatusBar } from './capacitor';
import { installNativeStatusBarSync } from './status-bar';

type WinWithCap = Window & {
  Capacitor?: {
    isNativePlatform: () => boolean;
    Plugins: {
      AppShell?: { setStatusBarColor: (opts: { color: string }) => Promise<void> };
      SystemBars?: { setStyle: (opts: { style: 'DARK' | 'LIGHT' | 'DEFAULT' }) => Promise<void> };
    };
  };
};

function installMockCapacitor(plugins: NonNullable<WinWithCap['Capacitor']>['Plugins']) {
  (window as WinWithCap).Capacitor = {
    isNativePlatform: () => true,
    Plugins: plugins,
  };
}

describe('setNativeStatusBar', () => {
  afterEach(() => {
    delete (window as WinWithCap).Capacitor;
    vi.restoreAllMocks();
  });

  it('applies AppShell.setStatusBarColor only after SystemBars.setStyle settles', async () => {
    const order: string[] = [];
    let finishStyle!: () => void;
    const setStyle = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          order.push('style:start');
          finishStyle = () => {
            order.push('style:end');
            resolve();
          };
        })
    );
    const setStatusBarColor = vi.fn(async ({ color }: { color: string }) => {
      order.push(`color:${color}`);
    });
    installMockCapacitor({
      SystemBars: { setStyle },
      AppShell: { setStatusBarColor },
    });

    setNativeStatusBar('#fbf7eb', false);
    expect(setStyle).toHaveBeenCalledWith({ style: 'LIGHT' });
    expect(setStatusBarColor).not.toHaveBeenCalled();

    finishStyle();
    await vi.waitFor(() => {
      expect(setStatusBarColor).toHaveBeenCalledWith({ color: '#fbf7eb' });
    });
    expect(order).toEqual(['style:start', 'style:end', 'color:#fbf7eb']);
  });

  it('drops stale colour updates when a newer status bar update supersedes them', async () => {
    const resolvers: (() => void)[] = [];
    const setStyle = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        })
    );
    const setStatusBarColor = vi.fn(async () => {});
    installMockCapacitor({
      SystemBars: { setStyle },
      AppShell: { setStatusBarColor },
    });

    setNativeStatusBar('#0a0a0a', true);
    setNativeStatusBar('#fbf7eb', false);

    resolvers[0]();
    await Promise.resolve();
    await Promise.resolve();
    expect(setStatusBarColor).not.toHaveBeenCalled();

    resolvers[1]();
    await vi.waitFor(() => {
      expect(setStatusBarColor).toHaveBeenCalledTimes(1);
      expect(setStatusBarColor).toHaveBeenCalledWith({ color: '#fbf7eb' });
    });
  });
});

describe('installNativeStatusBarSync', () => {
  afterEach(() => {
    delete (window as WinWithCap).Capacitor;
    document.body.innerHTML = '';
    document.body.style.backgroundColor = '';
    document.documentElement.style.backgroundColor = '';
    document.documentElement.removeAttribute('data-theme');
    vi.restoreAllMocks();
  });

  it('syncs near-opaque Paper surfaces and reacts to data-theme changes', async () => {
    vi.useFakeTimers();
    try {
      const setStyle = vi.fn(async () => {});
      const setStatusBarColor = vi.fn(async () => {});
      installMockCapacitor({
        SystemBars: { setStyle },
        AppShell: { setStatusBarColor },
      });

      const bar = document.createElement('div');
      bar.style.backgroundColor = 'rgba(251, 247, 235, 0.96)';
      document.body.appendChild(bar);
      document.elementFromPoint = vi.fn(() => bar);

      // jsdom does not implement canvas 2D pixel readback; parse rgba() directly for the probe.
      let lastFill = 'rgb(0, 0, 0)';
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        clearRect: () => {},
        fillRect: () => {},
        get fillStyle() {
          return lastFill;
        },
        set fillStyle(val: string) {
          lastFill = val;
        },
        getImageData: () => {
          const m = lastFill.match(
            /rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)/
          );
          if (!m) return { data: new Uint8ClampedArray([0, 0, 0, 0]) } as ImageData;
          const a = m[4] !== undefined ? Math.round(Number(m[4]) * 255) : 255;
          return {
            data: new Uint8ClampedArray([Number(m[1]), Number(m[2]), Number(m[3]), a]),
          } as ImageData;
        },
      } as unknown as CanvasRenderingContext2D);

      const stop = installNativeStatusBarSync();
      await vi.runAllTimersAsync();

      expect(setStyle).toHaveBeenCalledWith({ style: 'LIGHT' });
      expect(setStatusBarColor).toHaveBeenCalledWith({ color: '#fbf7eb' });

      // Switching theme updates data-theme on <html> and must re-sync.
      bar.style.backgroundColor = 'rgb(20, 20, 20)';
      document.documentElement.setAttribute('data-theme', 'obsidian');
      await vi.advanceTimersByTimeAsync(200);

      expect(setStyle).toHaveBeenLastCalledWith({ style: 'DARK' });
      expect(setStatusBarColor).toHaveBeenLastCalledWith({ color: '#141414' });

      stop();
    } finally {
      vi.useRealTimers();
    }
  });
  it('blends a see-through backdrop over the top bar instead of using the page colour', async () => {
    vi.useFakeTimers();
    try {
      const setStyle = vi.fn(async () => {});
      const setStatusBarColor = vi.fn(async () => {});
      installMockCapacitor({ SystemBars: { setStyle }, AppShell: { setStatusBarColor } });

      document.body.style.backgroundColor = 'rgb(10, 10, 10)';
      const bar = document.createElement('div');
      bar.style.backgroundColor = 'rgb(40, 40, 40)';
      const overlay = document.createElement('div');
      overlay.style.backgroundColor = 'rgba(0, 0, 0, 0.4)';
      document.body.append(bar, overlay);
      // A sheet's backdrop sits on top; the top bar and the page are under it.
      document.elementsFromPoint = vi.fn(() => [overlay, bar, document.body]);

      let lastFill = 'rgb(0, 0, 0)';
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        clearRect: () => {},
        fillRect: () => {},
        get fillStyle() {
          return lastFill;
        },
        set fillStyle(val: string) {
          lastFill = val;
        },
        getImageData: () => {
          const m = lastFill.match(
            /rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)/
          );
          if (!m) return { data: new Uint8ClampedArray([0, 0, 0, 0]) } as ImageData;
          const a = m[4] !== undefined ? Math.round(Number(m[4]) * 255) : 255;
          return {
            data: new Uint8ClampedArray([Number(m[1]), Number(m[2]), Number(m[3]), a]),
          } as ImageData;
        },
      } as unknown as CanvasRenderingContext2D);

      const stop = installNativeStatusBarSync();
      await vi.runAllTimersAsync();
      // 40% black over rgb(40,40,40): 0.6 * 40 = 24 (alpha 102/255 from the canvas).
      expect(setStatusBarColor).toHaveBeenLastCalledWith({ color: '#181818' });

      // A modal menu sets pointer-events: none on <body>, which hides the page
      // from hit testing; the probe must still see the top bar.
      overlay.remove();
      document.body.style.pointerEvents = 'none';
      document.elementsFromPoint = vi.fn(() =>
        document.body.style.pointerEvents === 'none'
          ? [document.documentElement]
          : [bar, document.body]
      );
      document.documentElement.style.backgroundColor = 'rgb(250, 250, 250)';
      document.documentElement.setAttribute('data-theme', 'menu-open');
      await vi.advanceTimersByTimeAsync(200);
      expect(setStatusBarColor).toHaveBeenLastCalledWith({ color: '#282828' });
      expect(document.body.style.pointerEvents).toBe('none');
      document.body.style.pointerEvents = '';

      // Backdrop gone: the top bar colour again.
      overlay.remove();
      document.elementsFromPoint = vi.fn(() => [bar, document.body]);
      await vi.advanceTimersByTimeAsync(200);
      expect(setStatusBarColor).toHaveBeenLastCalledWith({ color: '#282828' });
      stop();
    } finally {
      vi.useRealTimers();
      // @ts-expect-error jsdom has no elementsFromPoint; remove the stub.
      delete document.elementsFromPoint;
    }
  });
});
