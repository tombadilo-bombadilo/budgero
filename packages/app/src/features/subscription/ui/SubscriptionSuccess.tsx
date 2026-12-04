import { Trans } from '@lingui/react/macro';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Card } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import { CheckCircle, Github, Loader2, Mail, MessageSquare } from 'lucide-react';
import { waitForActiveSubscription } from '@features/subscription/lib/wait-for-activation';
import { openQuackback } from '@features/feedback';

type Activation = 'pending' | 'active' | 'slow';

const REPO_URL = 'https://github.com/tombadilo-bombadilo/budgero';
const CONTACT_EMAIL = 'hello@budgero.app';

// Thank-you page after a purchase: the Creem overlay navigates here when the
// payment completes, and hosted checkouts (Lemon Squeezy, or Creem's own
// redirect) return here. The webhook lands a moment after the payment, so the
// page waits for the subscription to turn active before refreshing.
export default function SubscriptionSuccess() {
  const queryClient = useQueryClient();
  const [activation, setActivation] = useState<Activation>('pending');

  useEffect(() => {
    let cancelled = false;
    void waitForActiveSubscription().then((active) => {
      if (cancelled) return;
      setActivation(active ? 'active' : 'slow');
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
      void queryClient.invalidateQueries({ queryKey: ['subscription'] });
    });
    return () => {
      cancelled = true;
    };
  }, [queryClient]);

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <Card className="max-w-lg w-full p-8 space-y-6">
        <div className="flex flex-col items-center text-center space-y-4">
          {activation === 'pending' ? (
            <Loader2 className="w-12 h-12 animate-spin text-muted-foreground" aria-hidden="true" />
          ) : (
            <CheckCircle
              className="w-12 h-12 text-green-600 dark:text-green-500"
              aria-hidden="true"
            />
          )}
          <h1 className="text-2xl font-semibold text-foreground text-balance">
            <Trans>Thank you for subscribing!</Trans>
          </h1>
          <p className="text-muted-foreground" role="status">
            {activation === 'pending' ? (
              <Trans>Your payment went through. Activating your subscription…</Trans>
            ) : activation === 'active' ? (
              <Trans>
                Your subscription is active. Your support keeps Budgero independent and private.
              </Trans>
            ) : (
              <Trans>
                Your payment went through. Activation is taking longer than usual, so your plan may
                take a few minutes to show as active. You can keep using Budgero in the meantime.
              </Trans>
            )}
          </p>
          <p className="text-sm text-muted-foreground">
            <Trans>
              A receipt is on its way to your email. You can see invoices, change your plan or
              cancel at any time in Settings → Subscription.
            </Trans>
          </p>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button asChild size="lg" className="flex-1">
            <Link to="/" replace>
              <Trans>Open your budget</Trans>
            </Link>
          </Button>
          <Button asChild size="lg" variant="outline" className="flex-1">
            <Link to="/settings/subscription" replace>
              <Trans>Manage subscription</Trans>
            </Link>
          </Button>
        </div>

        <div className="border-t pt-5 space-y-3">
          <p className="text-sm font-medium text-foreground text-center">
            <Trans>Want to help Budgero grow?</Trans>
          </p>
          <ul className="grid gap-2 text-sm">
            <li>
              <a
                href={REPO_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 text-primary hover:underline"
              >
                <Github className="h-4 w-4" aria-hidden="true" />
                <Trans>Star Budgero on GitHub</Trans>
              </a>
            </li>
            <li>
              <button
                type="button"
                onClick={openQuackback}
                className="inline-flex items-center gap-2 text-primary hover:underline"
              >
                <MessageSquare className="h-4 w-4" aria-hidden="true" />
                <Trans>Share feedback or ideas</Trans>
              </button>
            </li>
            <li className="inline-flex items-center gap-2 text-muted-foreground">
              <Mail className="h-4 w-4" aria-hidden="true" />
              <span>
                <Trans>
                  Questions? Write to us at{' '}
                  <a href={`mailto:${CONTACT_EMAIL}`} className="text-primary hover:underline">
                    {CONTACT_EMAIL}
                  </a>
                </Trans>
              </span>
            </li>
          </ul>
        </div>
      </Card>
    </div>
  );
}
