import { describe, expect, it } from 'vitest';
import { accountNoteFromMetadata, withAccountNote } from './edit-account-metadata';

describe('account note metadata', () => {
  it('reads the note from string or object metadata', () => {
    expect(accountNoteFromMetadata(undefined)).toBe('');
    expect(accountNoteFromMetadata('{"note":"IBAN ends 1234"}')).toBe('IBAN ends 1234');
    expect(accountNoteFromMetadata({ note: 42 })).toBe('');
    expect(accountNoteFromMetadata('not json')).toBe('');
  });

  it('keeps every other key when the note changes', () => {
    const stored = JSON.stringify({ cc_payment_category_id: 7, liability: true, debt_total: 5000 });
    expect(withAccountNote(stored, '  Joint card  ')).toEqual({
      cc_payment_category_id: 7,
      liability: true,
      debt_total: 5000,
      note: 'Joint card',
    });
  });

  it('removes the key for a blank note', () => {
    expect(withAccountNote({ note: 'old', linked_category_id: 3 }, '   ')).toEqual({
      linked_category_id: 3,
    });
  });
});
