import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

// A browser translator replaces the text nodes React owns: the next change to
// a select or label then throws NotFoundError and takes the whole app down.
it('tells browsers not to translate the app', () => {
  const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(doc.documentElement.getAttribute('translate')).toBe('no');
  expect(doc.querySelector('meta[name="google"]')?.getAttribute('content')).toBe('notranslate');
});
