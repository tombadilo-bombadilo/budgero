import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HTTP_PATHS } from '../src/platform/http.js';

const repo = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const SOURCES: Record<keyof typeof HTTP_PATHS, string> = {
  profile: 'app/src/shared/api/api-client.ts',
  budgetSpaces: 'app/src/shared/api/api-client.ts',
  databaseState: 'app/src/shared/api/api-client.ts',
  databaseBlob: 'app/src/shared/api/api-client.ts',
  versionLatest: 'app/src/shared/api/api-client.ts',
  pushQueue: 'app/src/shared/api/api-client.ts',
  health: 'app/src/shared/api/health.ts',
  login: 'server/internal/adapter/driving/http/routes/routes.go',
};

describe('HeadlessHttp path contract', () => {
  for (const [key, path] of Object.entries(HTTP_PATHS)) {
    it(`${path} appears in its source`, () => {
      const src = readFileSync(repo(SOURCES[key as keyof typeof HTTP_PATHS]), 'utf8');
      expect(src.includes(path), `missing path ${path}`).toBe(true);
    });
  }
});
