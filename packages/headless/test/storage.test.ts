import { describe, it, expect } from 'vitest';
import { installLocalStorageShim } from '../src/platform/storage.js';
import { t, msg, plural, select } from '../src/platform/lingui.js';

describe('localStorage shim', () => {
  it('is empty after installLocalStorageShim() even if a key was set before', () => {
    installLocalStorageShim();
    localStorage.setItem('a', '1');
    expect(localStorage.getItem('a')).toBe('1');
    expect(localStorage.length).toBe(1);
    expect(localStorage.key(0)).toBe('a');
    installLocalStorageShim();
    expect(localStorage.getItem('a')).toBeNull();
    expect(localStorage.length).toBe(0);
    localStorage.setItem('b', '2');
    localStorage.removeItem('b');
    localStorage.setItem('c', '3');
    localStorage.clear();
    expect(localStorage.length).toBe(0);
    expect(localStorage.key(0)).toBeNull();
  });
});

describe('localStorage key order', () => {
  it('removeItem keeps remaining keys indexable', () => {
    installLocalStorageShim();
    ['a', 'b', 'c'].forEach((k) => localStorage.setItem(k, k));
    localStorage.removeItem('b');
    expect(localStorage.length).toBe(2);
    expect(localStorage.key(1)).toBe('c');
  });
});

describe('lingui stub', () => {
  it('works as tagged template and function', () => {
    const x = 'World';
    expect(t`Hello ${x}!`).toBe('Hello World!');
    expect(t({ id: 'a.b', message: 'Msg' })).toBe('Msg');
    expect(t({ id: 'only.id' })).toBe('only.id');
    expect(msg({ id: 'k', message: 'M' })).toBe('M');
    expect(msg`n=${3}`).toBe('n=3');
    expect(plural(1, { one: '# item', other: '# items' })).toBe('1 item');
    expect(plural(3, { one: '# item', other: '# items' })).toBe('3 items');
    expect(select('b', { a: 'A', b: 'B', other: 'O' })).toBe('B');
    expect(select('z', { a: 'A', other: 'O' })).toBe('O');
  });
});
