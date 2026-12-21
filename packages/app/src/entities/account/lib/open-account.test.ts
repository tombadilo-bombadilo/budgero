import { describe, expect, it } from 'vitest';
import { openAccountId } from './open-account';

const accounts = [{ ID: 7 }, { ID: 8, Archived: true }];

describe('openAccountId', () => {
  it('finds the account of an open register', () => {
    expect(openAccountId('/accounts/7', accounts)).toBe(7);
    expect(openAccountId('/accounts/7/', accounts)).toBe(7);
  });

  it('ignores other pages, archived accounts and accounts of another budget', () => {
    for (const path of ['/accounts', '/accounts/all', '/accounts/8', '/accounts/9', '/budgeting']) {
      expect(openAccountId(path, accounts)).toBeUndefined();
    }
  });
});
