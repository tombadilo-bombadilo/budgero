import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import {
  __resetSessionsForTests,
  getOrCreateSession,
  getPendingTool,
  findSessionForTool,
  disposeSession,
} from './sessions.js';

describe('sessions', () => {
  afterEach(async () => {
    await disposeSession('u1', 'c1').catch(() => undefined);
    __resetSessionsForTests();
  });

  it('creates a session and tracks pending tool resolvers', async () => {
    const session = await getOrCreateSession('u1', 'c1');
    assert.ok(session.cwd);

    let resolved = '';
    const toolCallId = 'tool-1';
    const wait = new Promise<string>((resolve, reject) => {
      session.pendingTools.set(toolCallId, {
        toolName: 'query_budget',
        createdAt: Date.now(),
        resolve,
        reject,
      });
    });

    assert.equal(getPendingTool(toolCallId)?.toolName, 'query_budget');
    assert.equal(findSessionForTool(toolCallId)?.userId, 'u1');

    getPendingTool(toolCallId)?.resolve('ok-result');
    resolved = await wait;
    assert.equal(resolved, 'ok-result');
  });
});
