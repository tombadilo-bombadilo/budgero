import { Trans } from '@lingui/react/macro';
import { Server } from 'lucide-react';
import { hasServerPicker, openServerPicker } from '@shared/lib/native/capacitor';
import { Button } from '@shared/ui/button';
import { cn } from '@shared/lib/utils';

/**
 * Android app only: shows which server the app uses and opens the app's
 * "Server" dialog, where the user picks Budgero Cloud or types the address of
 * a self-hosted server.
 */
export function ServerSelector({ server, className }: { server: string; className?: string }) {
  if (!hasServerPicker()) return null;
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2',
        className
      )}
      data-testid="server-selector"
    >
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <Server className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">
            <Trans>Server</Trans>
          </p>
          <p className="truncate font-medium text-foreground">{server}</p>
        </div>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={openServerPicker}>
        <Trans>Change server</Trans>
      </Button>
    </div>
  );
}
