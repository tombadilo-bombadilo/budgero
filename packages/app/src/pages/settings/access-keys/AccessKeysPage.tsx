import { useMemo, useState } from 'react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, KeyRound, Plus, Trash2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import { Badge } from '@shared/ui/badge';
import { Alert, AlertDescription } from '@shared/ui/alert';
import { CenteredLoader } from '@shared/ui/CenteredLoader';
import { ConfirmDialog } from '@shared/ui/confirm-dialog';
import { accessKeysApi, type AccessKey } from '@shared/api/api-client';
import { useAvailableSpaces } from '@shared/runtime/runtime-provider';
import { SettingsPageHeader } from '@pages/settings/SettingsPageHeader';
import { ConnectDeviceDialog } from './ConnectDeviceDialog';

const ACCESS_KEYS_QUERY = ['access-keys'];

export default function AccessKeysPage() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const spaces = useAvailableSpaces();
  const [connectOpen, setConnectOpen] = useState(false);
  const [toRevoke, setToRevoke] = useState<AccessKey | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ACCESS_KEYS_QUERY,
    queryFn: () => accessKeysApi.list(),
  });

  const keys = useMemo(
    () => (data?.accessKeys ?? []).filter((key) => !key.revokedAt),
    [data?.accessKeys]
  );

  const spaceName = (spaceId: string) =>
    spaces.find((space) => space.space_id === spaceId)?.display_name ?? spaceId;

  const formatWhen = (value: string | null) =>
    value ? new Date(value).toLocaleString() : t`Never`;

  const revokeMutation = useMutation({
    mutationFn: (id: string) => accessKeysApi.revoke(id),
    onSuccess: () => {
      setToRevoke(null);
      void queryClient.invalidateQueries({ queryKey: ACCESS_KEYS_QUERY });
      toast.success(t`Access key revoked`);
    },
    onError: (err: Error) => {
      toast.error(t`Failed to revoke the access key: ${err.message}`);
    },
  });

  return (
    <div className="container max-w-3xl mx-auto p-4 sm:p-6 space-y-6 pb-24 sm:pb-6">
      <SettingsPageHeader
        title={t`Access keys`}
        description={t`Connect the Budgero command line tool or an AI assistant (MCP) to your budget.`}
      />

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
          <div className="space-y-1.5">
            <CardTitle>
              <Trans>Connected devices</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Each device has its own key for one workspace. Revoke a key to disconnect the device
                at once.
              </Trans>
            </CardDescription>
          </div>
          <Button onClick={() => setConnectOpen(true)} className="shrink-0">
            <Plus className="h-4 w-4 mr-2" />
            <Trans>Connect a device</Trans>
          </Button>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <CenteredLoader variant="icon" className="py-8" />
          ) : error ? (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>
                <Trans>Failed to load access keys. Please try again later.</Trans>
              </AlertDescription>
            </Alert>
          ) : keys.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground">
              <KeyRound className="h-6 w-6" />
              <p>
                <Trans>No devices are connected.</Trans>
              </p>
            </div>
          ) : (
            <ul className="divide-y">
              {keys.map((key) => (
                <li key={key.id} className="flex items-start justify-between gap-4 py-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium truncate">{key.name}</span>
                      <Badge variant="secondary">
                        {key.rights === 'write' ? t`Read and write` : t`Read only`}
                      </Badge>
                      {key.rights === 'write' && key.allowDestructive && (
                        <Badge variant="outline">
                          <Trans>Deletes allowed</Trans>
                        </Badge>
                      )}
                    </div>
                    <p className="text-sm text-muted-foreground">
                      <Trans>Workspace: {spaceName(key.spaceId)}</Trans>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <Trans>
                        Created {formatWhen(key.createdAt)} · Last used {formatWhen(key.lastUsedAt)}
                      </Trans>
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="shrink-0 text-destructive"
                    onClick={() => setToRevoke(key)}
                    aria-label={t`Revoke ${key.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <ConnectDeviceDialog open={connectOpen} onOpenChange={setConnectOpen} />

      <ConfirmDialog
        open={toRevoke !== null}
        onOpenChange={(open) => {
          if (!open) setToRevoke(null);
        }}
        title={t`Revoke access key?`}
        description={t`The device "${toRevoke?.name ?? ''}" loses access to this workspace at once. To connect it again, make a new code.`}
        confirmText={t`Revoke`}
        cancelText={t`Cancel`}
        loadingText={t`Revoking...`}
        variant="destructive"
        isLoading={revokeMutation.isPending}
        onConfirm={async () => {
          if (toRevoke) await revokeMutation.mutateAsync(toRevoke.id).catch(() => undefined);
        }}
      />
    </div>
  );
}
