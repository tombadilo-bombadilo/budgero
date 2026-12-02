import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DISALLOWED_CODING_TOOLS } from './agent-runner.js';

describe('disallowed coding tools', () => {
  it('only lists known Cursor SDK tool ids', () => {
    // `write` is not a valid SDK tool name and previously aborted Agent.create.
    assert.equal(DISALLOWED_CODING_TOOLS.includes('write' as never), false);
    for (const name of DISALLOWED_CODING_TOOLS) {
      assert.match(name, /^[a-z][A-Za-z0-9]*$/);
    }
  });
});
