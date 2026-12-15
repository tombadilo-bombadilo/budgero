import { t } from '@lingui/core/macro';

/**
 * What Budgero tells the user when the browser refuses to save because the
 * device (or the browser's storage) is full. In the reports seen so far
 * Budgero itself used under 100 MB of a 10 GB+ quota: the disk was full, so
 * the advice starts with freeing disk space.
 */
export function storageFullTitle(): string {
  return t`Your device is out of storage space`;
}

/** The long form, for the notice that stays up until it is closed. */
export function storageFullDescription(): string {
  return t`Budgero could not save recent changes on this device. Keep this tab open, free up disk space or remove other websites' data in your browser settings, then reload Budgero. To keep a copy of your budget, download a backup in Settings > Data Management.`;
}

/** The short form, where a failed action shows its own error. */
export function storageFullShortMessage(): string {
  return t`Your device is out of storage space, so this could not be saved. Free up disk space, then try again.`;
}
