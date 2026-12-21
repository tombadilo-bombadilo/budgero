import { Trans } from '@lingui/react/macro';

/** Stands in for the goal indicator of a budget row whose goal is paused this month. */
export function GoalPausedLabel() {
  return (
    <span
      className="shrink-0 text-[0.625rem] leading-3 font-medium text-muted-foreground"
      data-testid="goal-paused-label"
    >
      <Trans>Paused</Trans>
    </span>
  );
}
