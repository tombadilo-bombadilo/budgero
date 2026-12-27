import { describe, expect, it } from 'vitest';
import {
  BASE_MUTATION_FORMAT_VERSION,
  FormatTooNewError,
  isUpdateRequiredError,
  MUTATION_FORMAT_VERSION,
  mutationFormatVersion,
  normalizeMutationPayload,
  OP_CODE_FORMAT_VERSIONS,
  SNAPSHOT_DATA_FORMAT_VERSION,
  UnknownOpCodeError,
} from './sync-format.js';

describe('per-op mutation formats', () => {
  it('stamps ops that predate format 3 with the base format', () => {
    expect(mutationFormatVersion('transactions.update', { inflow: 1000 })).toBe(
      BASE_MUTATION_FORMAT_VERSION
    );
    expect(BASE_MUTATION_FORMAT_VERSION).toBe(2);
  });

  it('stamps newer ops, and lists of ops containing one, with their format', () => {
    expect(mutationFormatVersion('transactions.saveSplits', {})).toBe(3);
    expect(
      mutationFormatVersion('some.wrapper', {
        ops: [
          { op: 'transactions.update', args: {} },
          { op: 'payees.restore', args: {} },
        ],
      })
    ).toBe(3);
    expect(mutationFormatVersion('some.wrapper', { ops: [{ op: 'transactions.update' }] })).toBe(2);
  });

  it('stamps pageGuides.markSeen and syncedState.* with format 5, so older builds ask for an update', () => {
    expect(mutationFormatVersion('pageGuides.markSeen', { userId: 'u', guides: ['budget'] })).toBe(
      5
    );
    expect(mutationFormatVersion('syncedState.set', {})).toBe(5);
    expect(mutationFormatVersion('syncedState.merge', {})).toBe(5);
  });

  it('stamps transactions.updateTransferAmounts with format 6', () => {
    expect(mutationFormatVersion('transactions.updateTransferAmounts', {})).toBe(6);
  });

  it('stamps the goal timeframe ops with format 7', () => {
    expect(mutationFormatVersion('goals.setFrom', {})).toBe(7);
    expect(mutationFormatVersion('goals.endFrom', {})).toBe(7);
    expect(mutationFormatVersion('goals.update', { categoryId: 1 })).toBe(2);
  });

  it('stamps goals.setPaused with format 10', () => {
    expect(mutationFormatVersion('goals.setPaused', { goalId: 1 })).toBe(10);
  });

  it('asks for format 9 (one budget value on both transfer legs) per call', () => {
    expect(mutationFormatVersion('goals.update', { categoryId: 1, requiresFormat: 8 })).toBe(8);
    expect(
      mutationFormatVersion('transactions.updateTransferAmounts', {
        transferId: 't',
        requiresFormat: 9,
      })
    ).toBe(9);
  });

  it('asks for format 11 (split lines paying an on-budget loan), the newest this build reads', () => {
    expect(MUTATION_FORMAT_VERSION).toBe(11);
    expect(mutationFormatVersion('transactions.saveSplits', { requiresFormat: 11 })).toBe(11);
    expect(mutationFormatVersion('transactions.saveSplits', {})).toBeLessThan(11);
  });

  it('never stamps a format this build cannot read', () => {
    for (const version of Object.values(OP_CODE_FORMAT_VERSIONS)) {
      expect(version).toBeGreaterThan(BASE_MUTATION_FORMAT_VERSION);
      expect(version).toBeLessThanOrEqual(MUTATION_FORMAT_VERSION);
    }
  });

  it('keeps snapshots readable by format-2 builds', () => {
    expect(SNAPSHOT_DATA_FORMAT_VERSION).toBe(2);
  });
});

describe('normalizeMutationPayload across formats', () => {
  it('leaves format-2 and format-3 milliunit amounts alone', () => {
    const args = { inflow: 12340, outflow: 0 };
    expect(normalizeMutationPayload({ v: 2, op: 'transactions.add', args }).args).toEqual(args);
    expect(normalizeMutationPayload({ v: 3, op: 'transactions.saveSplits', args }).args).toEqual(
      args
    );
  });

  it('still upgrades unversioned decimal payloads', () => {
    expect(
      normalizeMutationPayload({ op: 'transactions.add', args: { inflow: 1.5 } }).args
    ).toEqual({ inflow: 1500 });
  });

  it('rejects formats newer than this build with an update-required error', () => {
    let caught: unknown;
    try {
      normalizeMutationPayload({ v: MUTATION_FORMAT_VERSION + 1, op: 'x', args: {} });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FormatTooNewError);
    expect(isUpdateRequiredError(caught)).toBe(true);
  });
});

describe('isUpdateRequiredError', () => {
  it('matches unknown op codes, including copies from another module instance', () => {
    expect(isUpdateRequiredError(new UnknownOpCodeError('a.b'))).toBe(true);
    const foreign = new Error('Unknown mutation op code: a.b');
    foreign.name = 'UnknownOpCodeError';
    expect(isUpdateRequiredError(foreign)).toBe(true);
    expect(isUpdateRequiredError(new Error('constraint failed'))).toBe(false);
  });
});
