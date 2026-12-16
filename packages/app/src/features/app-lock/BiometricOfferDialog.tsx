import { Trans } from '@lingui/react/macro';
import { Fingerprint } from 'lucide-react';
import { useEffect, useState } from 'react';

import {
  finishBiometricOffer,
  skipBiometricOffer,
  turnOnFingerprintUnlock,
  useBiometricOfferStore,
} from '@shared/lib/native/biometric-unlock';
import { getBiometricStatus } from '@shared/lib/native/capacitor';
import { Button } from '@shared/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@shared/ui/dialog';

/**
 * Android app: after the master password was typed, offer fingerprint unlock
 * once, when the phone has a fingerprint and it is not on yet. Any answer
 * (including closing the dialog) is remembered on this device.
 */
export function BiometricOfferDialog() {
  const requested = useBiometricOfferStore((s) => s.requested);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!requested) return;
    let cancelled = false;
    void getBiometricStatus().then((status) => {
      if (cancelled) return;
      if (status.enabled) finishBiometricOffer();
      else if (status.available) setOpen(true);
      else skipBiometricOffer();
    });
    return () => {
      cancelled = true;
    };
  }, [requested]);

  const close = () => {
    finishBiometricOffer();
    setOpen(false);
  };

  const enable = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await turnOnFingerprintUnlock();
    } finally {
      setBusy(false);
      close();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Fingerprint className="h-5 w-5" aria-hidden />
            <Trans>Use fingerprint to unlock?</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              Open Budgero with your fingerprint in place of the master password. You can change
              this later in Settings → Security.
            </Trans>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={busy}>
            <Trans>Not now</Trans>
          </Button>
          <Button onClick={() => void enable()} disabled={busy}>
            <Trans>Use fingerprint</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
