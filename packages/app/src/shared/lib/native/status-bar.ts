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

/** Near-opaque surfaces (like Paper's 96% top bar) count as fully opaque. */
const OPAQUE_ALPHA = 240;

/** Everything painted at the top edge, front to back. */
function stackAtTop(): Element[] {
  const x = Math.floor(window.innerWidth / 2);
  let stack: Element[] = [];
  if (typeof document.elementsFromPoint === 'function') {
    // Modal menus and sheets set pointer-events: none on <body>, which hides the
    // page (and its top bar) from hit testing. Lift it for this one synchronous
    // probe; nothing is painted or dispatched in between.
    const { body } = document;
    const previous = body?.style.pointerEvents ?? '';
    if (body) body.style.pointerEvents = 'auto';
    try {
      stack = document.elementsFromPoint(x, 1);
    } finally {
      if (body) body.style.pointerEvents = previous;
    }
  } else {
    let element = document.elementFromPoint(x, 1);
    while (element) {
      stack.push(element);
      element = element.parentElement;
    }
  }
  if (document.body && !stack.includes(document.body)) stack.push(document.body);
  if (document.documentElement && !stack.includes(document.documentElement)) {
    stack.push(document.documentElement);
  }
  return stack;
}

/**
 * Colour of whatever the page shows at its top edge. A see-through layer (the
 * dimmed backdrop behind a sheet or dialog) is blended over what lies under it,
 * so the band matches the dimmed top bar instead of jumping to the page colour.
 */
function topColor(): [number, number, number] | null {
  let r = 0;
  let g = 0;
  let b = 0;
  let coverage = 0;
  for (const candidate of stackAtTop()) {
    const rgba = toRgba(getComputedStyle(candidate).backgroundColor);
    if (!rgba || rgba[3] === 0) continue;
    const alpha = rgba[3] >= OPAQUE_ALPHA ? 1 : rgba[3] / 255;
    const weight = (1 - coverage) * alpha;
    r += weight * rgba[0];
    g += weight * rgba[1];
    b += weight * rgba[2];
    coverage += weight;
    if (coverage >= 0.999) break;
  }
  if (coverage < 0.999) return null;
  return [Math.round(r), Math.round(g), Math.round(b)];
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
