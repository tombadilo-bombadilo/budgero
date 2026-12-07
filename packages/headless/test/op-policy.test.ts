import { describe, it, expect } from 'vitest';
import { KNOWN_OP_CODES } from '@budgero/ops';
import { OP_POLICY, CLOSED_PREFIXES, tierOf, opsInNoTier } from '../src/api/op-policy.js';
import { UPDATE_COLUMN_ALLOWED } from '../src/writes/schemas.js';

describe('op policy', () => {
  it('every listed op (allowed + destructive + explicitly listed closed) is in KNOWN_OP_CODES', () => {
    const listed = [...OP_POLICY.allowed, ...OP_POLICY.destructive, ...OP_POLICY.closed];
    const missing = listed.filter((o) => !KNOWN_OP_CODES.has(o));
    expect(missing, `missing from registry: ${missing.join(', ')}`).toEqual([]);
  });
  it('every closed prefix matches at least one registry op', () => {
    const dead = CLOSED_PREFIXES.filter((p) => ![...KNOWN_OP_CODES].some((o) => o.startsWith(p)));
    expect(dead).toEqual([]);
  });
  it('tiers', () => {
    expect(tierOf('history.applyOps')).toBe('closed');
    expect(tierOf('transactions.add')).toBe('allowed');
    expect(tierOf('budgets.delete')).toBe('destructive');
    expect(tierOf('made.up')).toBe('closed');
  });
  it('no op appears in two tiers', () => {
    const all = [...OP_POLICY.allowed, ...OP_POLICY.destructive, ...OP_POLICY.closed];
    expect(new Set(all).size).toBe(all.length);
    for (const o of [...OP_POLICY.allowed, ...OP_POLICY.destructive]) {
      expect(
        CLOSED_PREFIXES.some((p) => o.startsWith(p)),
        o
      ).toBe(false);
    }
  });
  it('updateColumn columns exclude cleared', () => {
    expect(UPDATE_COLUMN_ALLOWED).not.toContain('cleared');
  });
  it('informational: registry ops in no tier', () => {
    const rest = opsInNoTier(KNOWN_OP_CODES);
    console.info(
      `op-policy: ${rest.length} registry ops in no explicit tier (closed by default):\n${rest.join('\n')}`
    );
    expect(Array.isArray(rest)).toBe(true);
  });
});
