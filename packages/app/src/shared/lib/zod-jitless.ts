import { z } from 'zod';

// The CSP has no 'unsafe-eval', so zod's `new Function` fast path can't run.
// Turn it off up front: zod then skips its eval probe, which a strict CSP
// reports as a violation even though zod catches the error. Imported first
// in main.tsx so it runs before any schema is created.
z.config({ jitless: true });
