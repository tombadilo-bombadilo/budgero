import { Trans, useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { docsUrl } from '@shared/lib/docs-url';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@shared/ui/dialog';

export interface ExchangeDifferenceExample {
  /** e.g. "25.00 USD" */
  sent: string;
  /** e.g. "10.00 EUR" */
  received: string;
  /** What was sent, at today's market rate (omit when sent in the budget currency). */
  sentValue?: string;
  /** What was received, at today's market rate (omit when received in the budget currency). */
  receivedValue?: string;
  /** The gain or loss, unsigned, e.g. "14.16 USD". */
  difference: string;
  isLoss: boolean;
}

interface ExchangeDifferenceExplainerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The numbers of the transfer on screen, when there is one. */
  example?: ExchangeDifferenceExample | null;
  /** Extra content under the explanation, e.g. an account's recent changes. */
  children?: ReactNode;
}

/** The section's heading anchor per docs language (headings are translated). */
const DOCS_SECTION: Record<string, string> = {
  en: '#exchange-gains-and-losses',
  de: '#wechselkursgewinne-und--verluste',
  es: '#ganancias-y-pérdidas-por-cambio',
  fr: '#gains-et-pertes-de-change',
  nl: '#koerswinst-en-koersverlies',
};

const Row = ({ label, value, strong }: { label: ReactNode; value: string; strong?: boolean }) => (
  <div className="flex items-baseline justify-between gap-3">
    <span className="text-muted-foreground">{label}</span>
    <span className={strong ? 'font-semibold tabular-nums' : 'tabular-nums'}>{value}</span>
  </div>
);

/**
 * "Why did my balance change?" for money moved between two currencies: what
 * an exchange gain or loss is, how the app counts it and where it shows.
 */
export function ExchangeDifferenceExplainer({
  open,
  onOpenChange,
  example,
  children,
}: ExchangeDifferenceExplainerProps) {
  const { i18n } = useLingui();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="exchange-difference-explainer">
        <DialogHeader>
          <DialogTitle>
            <Trans>Exchange gains and losses</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              When you move money between currencies, what arrives is rarely worth the same as what
              you sent.
            </Trans>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          {example && (
            <div
              className="space-y-1 rounded-md border bg-muted/30 p-3 text-xs"
              data-testid="exchange-difference-example"
            >
              <Row label={<Trans>You send</Trans>} value={example.sent} />
              {example.sentValue && (
                <Row label={<Trans>Worth today</Trans>} value={example.sentValue} />
              )}
              <Row label={<Trans>You receive</Trans>} value={example.received} />
              {example.receivedValue && (
                <Row label={<Trans>Worth today</Trans>} value={example.receivedValue} />
              )}
              <div className="border-t pt-1">
                <Row
                  label={
                    example.isLoss ? <Trans>Exchange loss</Trans> : <Trans>Exchange gain</Trans>
                  }
                  value={example.difference}
                  strong
                />
              </div>
            </div>
          )}

          <div className="space-y-1">
            <p className="font-medium">
              <Trans>Why it happens</Trans>
            </p>
            <p className="text-muted-foreground">
              <Trans>
                Banks and exchange services set their own rates and often charge a fee. Because of
                that, what arrives is usually worth a little less, or sometimes more.
              </Trans>
            </p>
          </div>

          <div className="space-y-1">
            <p className="font-medium">
              <Trans>How Budgero counts it</Trans>
            </p>
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>
                <Trans>Budgero saves both amounts exactly as your bank shows them.</Trans>
              </li>
              <li>
                <Trans>
                  For the transfer itself, both sides have the same value in your budget. A transfer
                  never creates or removes money on its own.
                </Trans>
              </li>
              <li>
                <Trans>
                  Right after, Budgero updates what the account is worth at today's market rate. The
                  difference is your exchange gain or loss.
                </Trans>
              </li>
            </ol>
          </div>

          <div className="space-y-1">
            <p className="font-medium">
              <Trans>Where you see it</Trans>
            </p>
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              <li>
                <Trans>
                  In the account: the "Exchange rate change" row above its transactions.
                </Trans>
              </li>
              <li>
                <Trans>
                  In Ready to Assign: the "Currency rate changes" line. Only accounts that are in
                  your budget count there.
                </Trans>
              </li>
            </ul>
            <p className="text-muted-foreground">
              <Trans>
                The same number also includes daily rate changes on money you keep in another
                currency. Each account has one number per day.
              </Trans>
            </p>
          </div>

          {children}

          <a
            href={`${docsUrl('multi-currency', i18n.locale)}${DOCS_SECTION[i18n.locale] ?? ''}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            <Trans>Read more in the docs</Trans>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </DialogContent>
    </Dialog>
  );
}
