import { Trans, useLingui } from '@lingui/react/macro';
import { useCallback, useEffect, useState } from 'react';
import { Megaphone, Send, FlaskConical } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@shared/ui/button';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import { cn } from '@shared/lib/utils';
import { useAdminApi } from '@features/admin/api/useAdminApi';
import type {
  ReleaseBroadcastPreview,
  ReleaseBroadcastStatus,
} from '@features/admin/model/admin-dashboard';
import { AdminCard } from '@pages/admin/components/admin-ui';

const POLL_MS = 2000;

/**
 * "New version" email: pick a changelog version (latest by default), preview
 * the rendered email, send a test to yourself, then send it to everyone who
 * has product update emails on. Each user gets a version at most once.
 */
export default function ReleaseEmailSection() {
  const { t } = useLingui();
  const adminApi = useAdminApi();
  const [version, setVersion] = useState<string>('');
  const [subject, setSubject] = useState('');
  const [status, setStatus] = useState<ReleaseBroadcastStatus | null>(null);
  const [preview, setPreview] = useState<ReleaseBroadcastPreview | null>(null);
  const [sendingTest, setSendingTest] = useState(false);
  const [starting, setStarting] = useState(false);

  const loadStatus = useCallback(
    async (v?: string) => {
      try {
        const next = await adminApi.getReleaseBroadcastStatus(v || undefined);
        setStatus(next);
        return next;
      } catch (error) {
        console.error('Failed to load release email status:', error);
        return null;
      }
    },
    [adminApi]
  );

  // First load picks the latest version and its default subject.
  useEffect(() => {
    void loadStatus().then((s) => {
      if (s) {
        setVersion(s.version);
        setSubject(s.subject);
      }
    });
  }, [loadStatus]);

  // Preview follows the version and the subject.
  useEffect(() => {
    if (!version) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      adminApi
        .getReleaseBroadcastPreview(version, subject)
        .then((p) => !cancelled && setPreview(p))
        .catch((error: unknown) => console.error('Failed to render release email:', error));
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [adminApi, version, subject]);

  // Poll while a send is running.
  const running = Boolean(status?.run?.running);
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => void loadStatus(version), POLL_MS);
    return () => window.clearInterval(id);
  }, [running, loadStatus, version]);

  const handleVersionChange = async (next: string) => {
    setVersion(next);
    const s = await loadStatus(next);
    if (s) setSubject(s.subject);
  };

  const handleSendTest = async () => {
    try {
      setSendingTest(true);
      const result = await adminApi.sendReleaseBroadcastTest(version, subject);
      if (result.dryRun) {
        toast.success(t`Dry run: the test email was not sent`);
      } else {
        toast.success(t`Test email sent to ${result.to}`);
      }
    } catch (error) {
      console.error('Failed to send release test email:', error);
      toast.error(t`Test email failed`, { description: t`Check the server logs.` });
    } finally {
      setSendingTest(false);
    }
  };

  const handleSend = async () => {
    if (!status) return;
    const count = status.eligible;
    const confirmed = window.confirm(
      status.dryRun
        ? t`Send the ${version} email to ${count} users? This is a dry run: nothing is sent.`
        : t`Send the ${version} email to ${count} users? This cannot be undone.`
    );
    if (!confirmed) return;
    try {
      setStarting(true);
      await adminApi.startReleaseBroadcast(version, subject);
      toast.success(t`Sending started`, {
        description: t`You can leave this page. Progress shows here.`,
      });
      await loadStatus(version);
    } catch (error) {
      console.error('Failed to start release email:', error);
      toast.error(t`Could not start sending`, {
        description: t`Check the server logs. Sending again is safe: users who got it are skipped.`,
      });
    } finally {
      setStarting(false);
    }
  };

  const run = status?.run;
  const eligible = status?.eligible ?? 0;

  return (
    <AdminCard
      icon={Megaphone}
      tone="indigo"
      title={<Trans>New version email</Trans>}
      description={
        <Trans>
          Email the changelog of a version to every user who has emails about new versions on. Each
          user gets a version once.
        </Trans>
      }
      contentClassName="space-y-4"
    >
      <div className="grid gap-4 md:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
        <div className="space-y-2">
          <Label htmlFor="release-email-version">
            <Trans>Version</Trans>
          </Label>
          <Select value={version} onValueChange={(v) => void handleVersionChange(v)}>
            <SelectTrigger id="release-email-version">
              <SelectValue placeholder={t`Loading...`} />
            </SelectTrigger>
            <SelectContent>
              {(status?.versions ?? []).map((v) => (
                <SelectItem key={v} value={v}>
                  {v}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="release-email-subject">
            <Trans>Subject</Trans>
          </Label>
          <Input
            id="release-email-subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
        </div>
      </div>

      {status && (
        <div className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
          <Trans>
            {status.version} | Recipients {status.eligible} | Already sent {status.alreadySent} |
            Opted out {status.optedOut}
          </Trans>
          {status.dryRun ? t` | DRY RUN` : ''}
        </div>
      )}

      {run && (
        <div className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
          {run.running ? (
            <Trans>
              Sending: {run.sent} of {run.eligible} sent, {run.failed} failed
            </Trans>
          ) : (
            <Trans>
              Last run: {run.sent} sent, {run.skipped} skipped, {run.failed} failed
            </Trans>
          )}
          {run.error ? ` | ${run.error}` : ''}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => void handleSendTest()}
          disabled={!version || sendingTest}
        >
          <FlaskConical className={cn('mr-2 h-4 w-4', sendingTest && 'animate-pulse')} />
          {sendingTest ? t`Sending...` : t`Send test to me`}
        </Button>
        <Button
          size="sm"
          onClick={() => void handleSend()}
          disabled={!status || !version || starting || running || eligible === 0}
        >
          <Send className={cn('mr-2 h-4 w-4', (starting || running) && 'animate-pulse')} />
          {running
            ? t`Sending...`
            : eligible === 0
              ? t`All caught up`
              : t`Send to ${eligible} users`}
        </Button>
      </div>

      {preview && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            <Trans>Preview. Subject: {preview.subject}</Trans>
          </p>
          <iframe
            title={t`Email preview`}
            sandbox=""
            srcDoc={preview.html}
            className="h-[640px] w-full rounded-md border bg-white"
          />
        </div>
      )}
    </AdminCard>
  );
}
