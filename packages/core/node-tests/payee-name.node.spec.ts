import { describe, expect, it } from 'vitest';
import { normalizePayeeName } from '../src';

describe('normalizePayeeName', () => {
  it.each([
    ['TESCO STORES 2284', 'tesco stores'],
    ['  Tesco   Stores ', 'tesco stores'],
    ['tesco-stores', 'tesco stores'],
    ['Tesco Stores #17', 'tesco stores'],
    ['Tesco Stores 12/03 2284', 'tesco stores'],
    ['Tesco Stores 12.03.2026', 'tesco stores'],
    ['AMZN Mktp US*2K4AB1', 'amzn mktp us'],
    ["McDonald's", 'mcdonalds'],
    ['McDonald’s 00451', 'mcdonalds'],
    ['Café Crème', 'cafe creme'],
    ['Пекара 1234', 'пекара'],
  ])('%s → %s', (name, key) => {
    expect(normalizePayeeName(name)).toBe(key);
  });

  it('keeps short numbers and a name that is only a number', () => {
    expect(normalizePayeeName('Studio 54')).toBe('studio 54');
    expect(normalizePayeeName('7-Eleven')).toBe('7 eleven');
    expect(normalizePayeeName('4711')).toBe('4711');
    expect(normalizePayeeName(' #12')).toBe('12');
    expect(normalizePayeeName('***')).toBe('');
    expect(normalizePayeeName('')).toBe('');
  });

  it('can keep the codes', () => {
    expect(normalizePayeeName('TESCO-Stores 2284', { keepCodes: true })).toBe('tesco stores 2284');
  });
});
