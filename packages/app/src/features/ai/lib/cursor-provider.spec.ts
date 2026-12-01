import { describe, expect, it } from 'vitest';
import type { LLMProvider } from '@budgero/core/browser';
import {
  DEFAULT_CURSOR_MODEL,
  DEFAULT_ENDPOINTS,
  isCloudEndpoint,
  PROVIDER_OPTIONS,
} from '@pages/settings/ai/ai-settings.constants';

describe('cursor provider settings', () => {
  it('includes cursor in provider options', () => {
    const values = PROVIDER_OPTIONS.map((o) => o.value);
    expect(values).toContain('cursor');
    expect(values).toContain('ollama');
    expect(values).toContain('openai-compatible');
  });

  it('treats cursor as a cloud endpoint regardless of URL', () => {
    expect(isCloudEndpoint('http://localhost:3100', '', 'cursor')).toBe(true);
    expect(isCloudEndpoint('http://localhost:11434', '', 'ollama')).toBe(false);
  });

  it('has a cursor default endpoint and model', () => {
    const provider: LLMProvider = 'cursor';
    expect(DEFAULT_ENDPOINTS[provider]).toBe('/cursor-bridge');
    expect(DEFAULT_CURSOR_MODEL).toBe('composer-2.5');
  });
});
