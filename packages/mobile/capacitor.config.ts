import type { CapacitorConfig } from '@capacitor/cli';

// The app shell loads the web app from a server (no bundled copy), so web
// releases reach the app without a store update. Test builds point at a dev
// server: BUDGERO_APP_URL=https://… BUDGERO_CLERK_HOST=….clerk.accounts.dev
const appUrl = process.env.BUDGERO_APP_URL ?? 'https://my.budgero.app';
const clerkHost = process.env.BUDGERO_CLERK_HOST ?? 'clerk.budgero.app';

const config: CapacitorConfig = {
  appId: 'app.budgero.mobile',
  appName: 'Budgero',
  webDir: 'www',
  server: {
    url: appUrl,
    errorPath: 'offline.html',
    // Clerk may move the page to its own host during sign-in; keep it in the app.
    allowNavigation: [clerkHost, 'accounts.budgero.app'],
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
