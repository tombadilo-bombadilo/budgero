import { describe, expect, it } from 'vitest';
import { formatAccountNumber } from './format';

describe('formatAccountNumber', () => {
  it('groups IBAN values in blocks of 4', () => {
    expect(formatAccountNumber('RO49AAAA1B31007593840000')).toBe('RO49 AAAA 1B31 0075 9384 0000');
    expect(formatAccountNumber('ro49 aaaa1b31007593840000')).toBe('RO49 AAAA 1B31 0075 9384 0000');
  });

  it('leaves non-IBAN identifiers unchanged', () => {
    expect(formatAccountNumber('1234567890')).toBe('1234567890');
    expect(formatAccountNumber('  ACCT-42  ')).toBe('ACCT-42');
  });
});
