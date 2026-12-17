/**
 * Android app: the app shell keeps the page below the status bar and paints
 * the band behind it. This keeps that band the same colour as whatever the page
 * shows at its top edge (the mobile top bar, or the page background).
 */
import { isNativeApp, setNativeStatusBar } from './capacitor';

let probe: CanvasRenderingContext2D | null | undefined;

/** Any CSS colour (the theme uses oklch) → [r, g, b, a]. */
function toRgba(color: string): [number, number, number, number] | null {
  if (probe === undefined) {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    probe = canvas.getContext('2d', { willReadFrequently: true });
  }
  if (!probe) return null;
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = '#000';
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  return [r, g, b, a];
}

/** Near-opaque surfaces (like Paper's 96% top bar) still determine the edge colour. */
const OPAQUE_ALPHA = 240;

/** Colour of whatever the page shows at its top edge. */
function topColor(): [number, number, number] | null {
  const chain: Element[] = [];
  let element = document.elementFromPoint(Math.floor(window.innerWidth / 2), 1);
  while (element) {
    chain.push(element);
    element = element.parentElement;
  }
  if (document.body && !chain.includes(document.body)) chain.push(document.body);
  if (document.documentElement && !chain.includes(document.documentElement)) {
    chain.push(document.documentElement);
  }
  for (const candidate of chain) {
    const rgba = toRgba(getComputedStyle(candidate).backgroundColor);
    if (rgba && rgba[3] >= OPAQUE_ALPHA) return [rgba[0], rgba[1], rgba[2]];
  }
  return null;
}

/** Starts the sync. Returns a function that stops it. No-op on the web. */
export function installNativeStatusBarSync(): () => void {
  if (!isNativeApp() || typeof MutationObserver === 'undefined') return () => {};

  let last = '';
  let timer: number | undefined;

  const apply = () => {
    timer = undefined;
    const rgb = topColor();
    if (!rgb) return;
    const hex = `#${rgb.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
    if (hex === last) return;
    last = hex;
    const luminance = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
    setNativeStatusBar(hex, luminance < 0.5);
  };
  const queue = () => {
    if (timer === undefined) timer = window.setTimeout(apply, 150);
  };

  // Theme changes flip a class or data-theme on <html>; page changes add or remove the bar.
  const observer = new MutationObserver(queue);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style', 'data-theme'],
  });
  observer.observe(document.body, { childList: true, subtree: true });
  apply();

  return () => {
    observer.disconnect();
    if (timer !== undefined) window.clearTimeout(timer);
  };
}
