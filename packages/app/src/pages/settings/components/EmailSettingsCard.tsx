import { Trans, useLingui } from '@lingui/react/macro';
import { Mail } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@shared/ui/card';
import { Label } from '@shared/ui/label';
import { Switch } from '@shared/ui/switch';
import { useProfile, useSetProductUpdateEmails } from '@entities/user/api/useAuth';
import { IS_SELF_HOSTABLE_BUILD } from '@shared/lib/env';

/**
 * Opt-out for the "new version" announcement emails. Self-hosted builds send
 * no email, so the card is not shown there.
 */
export function EmailSettingsCard() {
  const { t } = useLingui();
  const { data: profile } = useProfile();
  const mutation = useSetProductUpdateEmails();

  if (IS_SELF_HOSTABLE_BUILD) return null;

  const serverEnabled = profile?.preferences?.product_update_emails ?? true;
  const enabled = mutation.isPending
    ? (mutation.variables?.enabled ?? serverEnabled)
    : serverEnabled;

  const handleToggle = (next: boolean) => {
    mutation.mutate(
      { enabled: next },
      {
        onError: () =>
          toast.error(t`Couldn't save your email setting`, {
            description: t`Check your connection and try again.`,
          }),
      }
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="h-5 w-5" />
          <Trans>Emails</Trans>
        </CardTitle>
        <CardDescription>
          <Trans>Choose which emails Budgero sends you.</Trans>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="product-update-emails-toggle" className="text-sm font-medium">
              <Trans>Emails about new versions</Trans>
            </Label>
            <p className="text-sm text-muted-foreground">
              <Trans>
                A short email with what changed when a new version of Budgero comes out. Emails
                about your account and subscription always arrive.
              </Trans>
            </p>
          </div>
          <Switch
            id="product-update-emails-toggle"
            checked={enabled}
            onCheckedChange={handleToggle}
            disabled={!profile}
          />
        </div>
      </CardContent>
    </Card>
  );
}
