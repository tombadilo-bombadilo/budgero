import type { CapacitorConfig } from '@capacitor/cli';

// The app shell loads the web app from a server (no bundled copy), so web
// releases reach the app without a store update. Test builds point at a dev
// server: BUDGERO_APP_URL=https://… BUDGERO_CLERK_HOST=….clerk.accounts.dev
const appUrl = process.env.BUDGERO_APP_URL ?? 'https://my.budgero.app';
const clerkHost = process.env.BUDGERO_CLERK_HOST ?? 'clerk.budgero.app';
// Google "web" OAuth client that Clerk's Google connection uses; native
// sign-in asks Google for an ID token issued to it (not a secret).
const googleWebClientId =
  process.env.BUDGERO_GOOGLE_WEB_CLIENT_ID ??
  '125136567852-ufgk7773dae5gfko54fbpp6c1mft2vel.apps.googleusercontent.com';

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
  plugins: {
    GoogleSignIn: { serverClientId: googleWebClientId },
    // The page declares viewport-fit=cover; saying so up front avoids a jump
    // while the first page loads.
    SystemBars: { initialViewportFitValueHint: 'cover' },
    LocalNotifications: { smallIcon: 'ic_stat_budgero' },
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
