import { msg } from '@lingui/core/macro';
import type { MessageDescriptor } from '@lingui/core';
import type { LLMProvider } from '@budgero/core/browser';

export interface ProviderOption {
  value: LLMProvider;
  label: MessageDescriptor;
  description: MessageDescriptor;
}

export const PROVIDER_OPTIONS: ProviderOption[] = [
  {
    value: 'ollama',
    label: msg`Ollama`,
    description: msg`Run models locally with Ollama`,
  },
  {
    value: 'lmstudio',
    label: msg`LM Studio`,
    description: msg`Connect to LM Studio server`,
  },
  {
    value: 'openai-compatible',
    label: msg`OpenAI Compatible`,
    description: msg`Any OpenAI-compatible API`,
  },
  {
    value: 'cursor',
    label: msg`Cursor`,
    description: msg`Use your Cursor API key via the Budgero bridge`,
  },
];

export const DEFAULT_ENDPOINTS: Record<LLMProvider, string> = {
  ollama: 'http://localhost:11434',
  lmstudio: 'http://localhost:1234',
  'openai-compatible': 'http://localhost:8080/v1',
  // Unused for Cursor (bridge path); kept so provider switches stay typed.
  cursor: '/cursor-bridge',
};

export const DEFAULT_CURSOR_MODEL = 'composer-2.5';

export const DEFAULT_TEXT_MODEL = 'llama3.2';
export const DEFAULT_VISION_MODEL = 'qwen3-vl-8b';
export const DEFAULT_PROVIDER: LLMProvider = 'ollama';
export const DEFAULT_ENDPOINT = DEFAULT_ENDPOINTS[DEFAULT_PROVIDER];

/**
 * Returns true when the endpoint points at the local machine or a private
 * network (so financial data never leaves the user's network). Anything else
 * — a public hostname or IP — is treated as a third-party / cloud endpoint.
 */
export const isLocalEndpoint = (url: string): boolean => {
  let host: string;
  try {
    host = new URL(url.trim()).hostname.toLowerCase();
  } catch {
    // Unparseable / partial URL — assume local so we don't nag prematurely.
    return true;
  }

  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true;
  }
  if (host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]') {
    return true;
  }

  // Private IPv4 ranges (RFC 1918) + link-local.
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;

  return false;
};

/**
 * Whether the current config sends data off the local network: either a
 * non-local endpoint or an API key is set (keys only matter for remote APIs).
 */
export const isCloudEndpoint = (url: string, apiKey: string, provider?: LLMProvider): boolean =>
  provider === 'cursor' || Boolean(apiKey.trim()) || !isLocalEndpoint(url);

export const RECOMMENDED_TEXT_MODELS = [
  { name: 'qwen3', description: msg`Excellent for structured outputs` },
  { name: 'llama3.2', description: msg`Fast and accurate` },
  { name: 'mistral', description: msg`Good balance of speed and quality` },
];

export const RECOMMENDED_VISION_MODELS = [
  { name: 'qwen3-vl-8b', description: msg`Best for documents (~6GB)` },
  { name: 'qwen3-vl-4b', description: msg`Lighter option (~3GB)` },
  { name: 'llava-llama3', description: msg`Good general vision` },
];
