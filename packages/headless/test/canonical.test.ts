import { describe, expect, it } from 'vitest';
import { bodyHash, canonicalJson, newNonce, opIdFor } from '../src/writes/canonical.js';

describe('canonical', () => {
  it('sorts keys, no whitespace', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}');
  });
  it('bodyHash equal for the same body with reordered keys and whitespace', () => {
    const a = JSON.parse('{ "x": 1,\n "y": {"b":2, "a":1} }');
    const b = JSON.parse('{"y":{"a":1,"b":2},"x":1}');
    expect(bodyHash('POST', '/v1/x', a)).toBe(bodyHash('POST', '/v1/x', b));
  });
  it('bodyHash differs for POST vs PATCH on the same path', () => {
    expect(bodyHash('POST', '/v1/x', {})).not.toBe(bodyHash('PATCH', '/v1/x', {}));
  });
  it('opIdFor is deterministic, distinct per index, prefixed', () => {
    const n = newNonce();
    expect(n).toMatch(/^[0-9a-f]{64}$/);
    expect(opIdFor(n, 1)).toBe(opIdFor(n, 1));
    expect(opIdFor(n, 1)).not.toBe(opIdFor(n, 2));
    expect(opIdFor(n, 1)).toMatch(/^hdl_[0-9a-f]{64}$/);
  });
});
