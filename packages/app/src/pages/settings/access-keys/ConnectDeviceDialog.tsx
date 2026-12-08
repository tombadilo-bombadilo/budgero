import { useEffect, useState } from 'react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, Terminal } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@shared/ui/dialog';
import { Button } from '@shared/ui/button';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import { Checkbox } from '@shared/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@shared/ui/radio-group';
import { accessKeysApi, type AccessKey, type AccessKeyRights } from '@shared/api/api-client';
import { useRuntime, useActiveSpace } from '@shared/runtime/runtime-provider';
import { useUiStore } from '@shared/store/useUiStore';
import {
  PAIRING_TTL_MS,
  connectCommand,
  derivePairingKeys,
  encryptPairingBundle,
  formatPairingCode,
  generatePairingCode,
  isSpaceKeyBase64,
  resolveApiUrl,
  type PairingBundle,
} from '@features/access-keys/lib/pairing';

const NAME_MAX = 60;

/** The API base this app talks to: what the bundle carries and what `--server` names. */
function appApiUrl(): string {
  return resolveApiUrl(import.meta.env.VITE_API_BASE_URL || '/api/v1', window.location.origin);
}

interface ConnectDeviceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface CreatedKey {
  key: string;
  accessKey: AccessKey;
}

interface ShownCode {
  code: string;
  expiresAt: number;
}

export function ConnectDeviceDialog({ open, onOpenChange }: ConnectDeviceDialogProps) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const runtime = useRuntime();
  const activeSpace = useActiveSpace();
  const selectedBudget = useUiStore((state) => state.selectedBudget);

  const [name, setName] = useState('');
  const [rights, setRights] = useState<AccessKeyRights>('read');
  const [allowDeletes, setAllowDeletes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedKey | null>(null);
  const [shown, setShown] = useState<ShownCode | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!shown) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [shown]);

  const reset = () => {
    setName('');
    setRights('read');
    setAllowDeletes(false);
    setBusy(false);
    setCreated(null);
    setShown(null);
  };

  const handleOpenChange = (next: boolean) => {
    if (busy) return;
    if (!next) {
      // The access key string only lives in this dialog: drop it on close.
      reset();
      void queryClient.invalidateQueries({ queryKey: ['access-keys'] });
    }
    onOpenChange(next);
  };

  /** Encrypts the bundle under a fresh code and uploads it. Returns the code shown to the user. */
  const pair = async (createdKey: CreatedKey, spaceKey: string): Promise<ShownCode> => {
    if (!activeSpace || !selectedBudget) throw new Error('no active budget');
    const code = generatePairingCode();
    const { lookupId, encKey } = await derivePairingKeys(code);
    const bundle: PairingBundle = {
      v: 1,
      apiUrl: appApiUrl(),
      spaceId: activeSpace.space_id,
      spaceName: activeSpace.display_name,
      budgetId: selectedBudget.ID,
      budgetName: selectedBudget.Name,
      accessKey: createdKey.key,
      spaceKey,
      rights: createdKey.accessKey.rights,
      allowDestructive: createdKey.accessKey.allowDestructive,
      keyName: createdKey.accessKey.name,
    };
    const ciphertext = await encryptPairingBundle(encKey, bundle);
    await accessKeysApi.createPairing({
      lookupId,
      ciphertext,
      accessKeyId: createdKey.accessKey.id,
    });
    return { code, expiresAt: Date.now() + PAIRING_TTL_MS };
  };

  const exportSpaceKey = (): string | null => {
    const key = runtime.exportSpaceKey();
    return key && isSpaceKeyBase64(key) ? key : null;
  };

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error(t`Give the device a name.`);
      return;
    }
    if (!activeSpace || !selectedBudget) {
      toast.error(t`Open a budget first.`);
      return;
    }
    const spaceKey = exportSpaceKey();
    if (!spaceKey) {
      toast.error(t`The workspace key is not available. Unlock Budgero and try again.`);
      return;
    }

    setBusy(true);
    let createdKey: CreatedKey | null = null;
    try {
      createdKey = await accessKeysApi.create({
        spaceId: activeSpace.space_id,
        name: trimmed,
        rights,
        allowDestructive: rights === 'write' && allowDeletes,
      });
      const next = await pair(createdKey, spaceKey);
      setCreated(createdKey);
      setShown(next);
      setNow(Date.now());
    } catch (error) {
      // A key without a pairing is useless: remove it again.
      if (createdKey) {
        await accessKeysApi.revoke(createdKey.accessKey.id).catch(() => undefined);
      }
      const message = error instanceof Error ? error.message : String(error);
      toast.error(t`Could not create the code: ${message}`);
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['access-keys'] });
    }
  };

  const handleNewCode = async () => {
    if (!created) return;
    const spaceKey = exportSpaceKey();
    if (!spaceKey) {
      toast.error(t`The workspace key is not available. Unlock Budgero and try again.`);
      return;
    }
    setBusy(true);
    try {
      setShown(await pair(created, spaceKey));
      setNow(Date.now());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(t`Could not create the code: ${message}`);
    } finally {
      setBusy(false);
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t`Copied to clipboard`);
    } catch {
      toast.error(t`Failed to copy`);
    }
  };

  const command = connectCommand(appApiUrl());
  const remainingMs = shown ? Math.max(0, shown.expiresAt - now) : 0;
  const expired = shown !== null && remainingMs === 0;
  const minutes = Math.floor(remainingMs / 60000);
  const seconds = String(Math.floor((remainingMs % 60000) / 1000)).padStart(2, '0');

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <Trans>Connect a device</Trans>
          </DialogTitle>
          <DialogDescription>
            {shown ? (
              <Trans>
                Run the command on the device, then type the code. The code works one time.
              </Trans>
            ) : (
              <Trans>
                Give the Budgero command line tool or an AI assistant (MCP) access to this
                workspace.
              </Trans>
            )}
          </DialogDescription>
        </DialogHeader>

        {shown ? (
          <div className="space-y-5">
            <div className="space-y-2">
              <Label>
                <Trans>Command</Trans>
              </Label>
              <div className="flex gap-2">
                <div className="flex flex-1 items-center gap-2 rounded-md bg-muted px-3 py-2 font-mono text-sm">
                  <Terminal className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="break-all">{command}</span>
                </div>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => void copy(command)}
                  aria-label={t`Copy command`}
                >
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              <Label>
                <Trans>Code</Trans>
              </Label>
              <div className="flex items-center gap-2">
                <div
                  className={`flex-1 rounded-md border px-3 py-4 text-center font-mono text-3xl font-semibold tracking-widest ${expired ? 'text-muted-foreground line-through' : ''}`}
                  data-testid="pairing-code"
                >
                  {formatPairingCode(shown.code)}
                </div>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => void copy(formatPairingCode(shown.code))}
                  disabled={expired}
                  aria-label={t`Copy code`}
                >
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">
                {expired ? (
                  <Trans>The code has expired. Make a new code to continue.</Trans>
                ) : (
                  <Trans>
                    The code expires in {minutes}:{seconds}.
                  </Trans>
                )}
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="access-key-name">
                <Trans>Device name</Trans>
              </Label>
              <Input
                id="access-key-name"
                value={name}
                maxLength={NAME_MAX}
                onChange={(event) => setName(event.target.value)}
                placeholder={t`Laptop`}
                autoFocus
              />
            </div>

            <div className="space-y-2">
              <Label>
                <Trans>Rights</Trans>
              </Label>
              <RadioGroup
                value={rights}
                onValueChange={(value) => {
                  const next = value as AccessKeyRights;
                  setRights(next);
                  if (next === 'read') setAllowDeletes(false);
                }}
                className="space-y-2"
              >
                <div className="flex items-start gap-3">
                  <RadioGroupItem value="read" id="access-key-read" className="mt-1" />
                  <div className="space-y-1">
                    <Label htmlFor="access-key-read" className="text-sm font-medium">
                      <Trans>Read only</Trans>
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      <Trans>The device can see the budget, but it cannot change anything.</Trans>
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <RadioGroupItem value="write" id="access-key-write" className="mt-1" />
                  <div className="space-y-1">
                    <Label htmlFor="access-key-write" className="text-sm font-medium">
                      <Trans>Read and write</Trans>
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      <Trans>The device can add and edit transactions and move money.</Trans>
                    </p>
                  </div>
                </div>
              </RadioGroup>
            </div>

            <div className="flex items-start gap-3">
              <Checkbox
                id="access-key-deletes"
                checked={rights === 'write' && allowDeletes}
                disabled={rights !== 'write'}
                onCheckedChange={(checked) => setAllowDeletes(checked === true)}
                className="mt-0.5"
              />
              <div className="space-y-1">
                <Label htmlFor="access-key-deletes" className="text-sm font-medium">
                  <Trans>Allow deletes</Trans>
                </Label>
                <p className="text-sm text-muted-foreground">
                  <Trans>The device can delete transactions. Only with read and write.</Trans>
                </p>
              </div>
            </div>
          </div>
        )}

        <DialogFooter>
          {shown ? (
            <>
              {expired && (
                <Button
                  variant="outline"
                  onClick={() => void handleNewCode()}
                  disabled={busy}
                  loading={busy}
                >
                  <Trans>Make a new code</Trans>
                </Button>
              )}
              <Button onClick={() => handleOpenChange(false)} disabled={busy}>
                <Trans>Done</Trans>
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={busy}>
                <Trans>Cancel</Trans>
              </Button>
              <Button
                onClick={() => void handleCreate()}
                disabled={busy || !name.trim()}
                loading={busy}
              >
                <Trans>Create code</Trans>
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
