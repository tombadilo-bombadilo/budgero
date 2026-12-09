import { testConnection } from '@features/ai/lib/client';
import { wasBlockedByCsp } from './csp-violations';

function violation(blockedURI: string, effectiveDirective = 'connect-src') {
  const event = new Event('securitypolicyviolation');
  Object.assign(event, { blockedURI, effectiveDirective });
  document.dispatchEvent(event);
}

afterEach(() => vi.unstubAllGlobals());

it('matches a blocked connection by origin', () => {
  violation('http://192.168.1.50:11434/api/tags');
  expect(wasBlockedByCsp('http://192.168.1.50:11434')).toBe(true);
  expect(wasBlockedByCsp('http://192.168.1.50:1234')).toBe(false);
  expect(wasBlockedByCsp('not a url')).toBe(false);
});

it('ignores other directives', () => {
  violation('https://img.example.com/x.png', 'img-src');
  expect(wasBlockedByCsp('https://img.example.com')).toBe(false);
});

it('explains a CSP block in the AI connection test', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      violation(url);
      return Promise.reject(new TypeError('Failed to fetch'));
    })
  );
  const result = await testConnection({
    provider: 'ollama',
    endpointURL: 'http://10.0.0.7:11434',
    textModel: 'llama3.2',
    visionModel: 'llava',
  });
  expect(result.success).toBe(false);
  expect(result.error).toContain('http://10.0.0.7:11434');
  expect(result.error).toContain('CSP_CONNECT_SRC');
});
