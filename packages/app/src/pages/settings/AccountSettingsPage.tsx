import { useRef } from 'react';
import { Trans } from '@lingui/react/macro';
import { UserProfile } from '@clerk/clerk-react';
import { useIsMobile } from '@shared/hooks/useIsMobile';
import { useConnectivity } from '@shared/hooks/useConnectivity';
import { Alert, AlertDescription, AlertTitle } from '@shared/ui/alert';
import { Button } from '@shared/ui/button';
import { WifiOff } from 'lucide-react';

/** Clerk's hash route for the page that holds its "Delete account" button. */
const CLERK_SECURITY_HASH = '#/security';

export default function AccountSettingsPage() {
  const profileRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const connectivity = useConnectivity();
  const isConnectivityReady = connectivity.lastChecked > 0;
  const requiresOnline =
    isConnectivityReady && (!connectivity.apiReachable || !connectivity.clerkToken);
  if (requiresOnline) {
    return (
      <div className={`container max-w-4xl mx-auto p-4 sm:p-6 ${isMobile ? 'pb-1' : 'pb-6'}`}>
        <Alert variant="default" className="border border-dashed">
          <WifiOff className="h-4 w-4" />
          <AlertTitle>
            <Trans>Internet connection required</Trans>
          </AlertTitle>
          <AlertDescription>
            <Trans>
              Account settings need a live connection to Clerk. Please reconnect to the internet and
              try again.
            </Trans>
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  return (
    <div className={`container max-w-4xl mx-auto p-4 sm:p-6 ${isMobile ? 'pb-1' : 'pb-6'}`}>
      <div ref={profileRef}>
        <UserProfile
          routing="hash"
          appearance={{
            // Provider already sets baseTheme, no need to override here
            elements: {
              rootBox: 'w-full max-w-full min-w-0',
              card: 'w-full max-w-full min-w-0 bg-transparent shadow-none border-0 p-0',
              main: 'w-full max-w-full',
              content: 'w-full max-w-full overflow-hidden',
              page: 'w-full max-w-full',
              pageScrollBox: 'overflow-auto',
              // Hide Clerk sidebar on small screens to prevent off-canvas overflow
              navbar: 'hidden md:block bg-transparent border-0',
            },
          }}
        />
      </div>
      <section className="mt-6 space-y-2 border-t pt-6">
        <h2 className="text-base font-medium">
          <Trans>Delete account</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>
            This permanently deletes your budgets and your data, including budgets you share with
            others. A running subscription is cancelled. To keep a copy, download a backup first.
          </Trans>
        </p>
        <Button
          variant="outline"
          onClick={() => {
            window.location.hash = CLERK_SECURITY_HASH;
            profileRef.current?.scrollIntoView({ block: 'start' });
          }}
        >
          <Trans>Go to account deletion</Trans>
        </Button>
      </section>
    </div>
  );
}
