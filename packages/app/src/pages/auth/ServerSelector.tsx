import { Trans } from '@lingui/react/macro';
import { hasServerPicker, openServerPicker } from '@shared/lib/native/capacitor';

/**
 * Android app only: shows which server the app uses and opens the app's
 * "Server" dialog, where the user picks Budgero Cloud or types the address of
 * a self-hosted server.
 */
export function ServerSelector({ server }: { server: string }) {
  if (!hasServerPicker()) return null;
  return (
    <p className="text-center text-sm text-muted-foreground" data-testid="server-selector">
      <Trans>
        Server: <span className="font-medium text-foreground">{server}</span>
      </Trans>{' '}
      <button
        type="button"
        onClick={openServerPicker}
        className="font-medium text-primary underline-offset-4 hover:underline"
      >
        <Trans>Change server</Trans>
      </button>
    </p>
  );
}
