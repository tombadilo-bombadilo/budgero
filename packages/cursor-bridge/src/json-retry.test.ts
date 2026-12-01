import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/** Mirror of the app-side JSON fence strip used for oneshot retries. */
function extractJsonObject(text: string): string {
  let result = text.trim();
  if (result.startsWith('```')) {
    result = result.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
  }
  const match = result.match(/\{[\s\S]*\}/);
  return match?.[0] ?? result;
}

describe('json parse retry helper', () => {
  it('extracts JSON from fenced model output', () => {
    const parsed = JSON.parse(
      extractJsonObject('```json\n{"categorizations":[]}\n```')
    );
    assert.deepEqual(parsed, { categorizations: [] });
  });

  it('extracts JSON wrapped in prose', () => {
    const parsed = JSON.parse(
      extractJsonObject('Here you go:\n{"transactions":[],"confidence":0.9}\nThanks')
    );
    assert.deepEqual(parsed, { transactions: [], confidence: 0.9 });
  });
});
