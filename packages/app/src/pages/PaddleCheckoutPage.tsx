import { Trans } from '@lingui/react/macro';
import { useEffect, useState } from 'react';
import { Card } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import { subscriptionApi } from '@shared/api/api-client';
import { initPaddle } from '@features/subscription/lib/paddle';

/**
 * Paddle's default payment link. Paddle's emails (update payment method,
 * failed renewal) send customers here with `?_ptxn=<transaction>`; Paddle.js
 * opens that transaction's checkout as soon as it is initialized. Public:
 * the customer may not be signed in.
 */
export default function PaddleCheckoutPage() {
  const [failed, setFailed] = useState(false);
  const hasTransaction = new URLSearchParams(window.location.search).has('_ptxn');

  useEffect(() => {
    if (!hasTransaction) return;
    let cancelled = false;
    subscriptionApi
      .getPaddleConfig()
      .then((config) =>
        initPaddle({ clientToken: config.client_token, environment: config.environment })
      )
      .catch((err: unknown) => {
        console.warn('Paddle checkout unavailable', err);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [hasTransaction]);

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <Card className="max-w-md w-full p-8 text-center space-y-4">
        <p className="text-muted-foreground">
          {hasTransaction && !failed ? (
            <Trans>Opening secure checkout…</Trans>
          ) : (
            <Trans>This checkout link is not available. Manage billing from Settings.</Trans>
          )}
        </p>
        <Button variant="outline" onClick={() => window.location.assign('/settings/subscription')}>
          <Trans>Open Budgero</Trans>
        </Button>
      </Card>
    </div>
  );
}
