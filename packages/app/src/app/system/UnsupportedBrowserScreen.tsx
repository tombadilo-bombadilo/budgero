import { Trans } from '@lingui/react/macro';

/** Inline styles only: a browser this old drops the app's stylesheet. */
export function UnsupportedBrowserScreen() {
  return (
    <main
      style={{
        maxWidth: 420,
        margin: '0 auto',
        padding: '96px 24px',
        fontFamily: 'system-ui, sans-serif',
        lineHeight: 1.5,
        textAlign: 'center',
      }}
    >
      <h1 style={{ fontSize: 22, fontWeight: 600, margin: '0 0 12px' }}>
        <Trans>Your browser is too old for Budgero</Trans>
      </h1>
      <p style={{ margin: 0 }}>
        <Trans>
          Update it, or open Budgero in a current version of Chrome, Edge, Firefox or Safari. Your
          budgets are not affected.
        </Trans>
      </p>
    </main>
  );
}
