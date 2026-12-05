/* eslint-disable react-refresh/only-export-components */
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Card, CardContent, CardHeader } from '@shared/ui/card';
import { cn } from '@shared/lib/utils';

/**
 * The cloud admin's visual language, shared by the dashboard, users and
 * database pages: a page shell with a title row, cards with an icon chip,
 * KPI tiles, soft status pills and empty states. Colors come from theme
 * tokens or translucent tints so light and dark both work.
 */

export type Tone = 'neutral' | 'green' | 'blue' | 'amber' | 'red' | 'violet' | 'indigo';

export const TONE_CLASS: Record<Tone, string> = {
  neutral: 'bg-muted text-muted-foreground',
  green: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  blue: 'bg-sky-500/15 text-sky-700 dark:text-sky-400',
  amber: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  red: 'bg-red-500/15 text-red-700 dark:text-red-400',
  violet: 'bg-violet-500/15 text-violet-700 dark:text-violet-400',
  indigo: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-400',
};

/** A small rounded status label. */
export function Pill({
  tone = 'neutral',
  icon: Icon,
  children,
  className,
}: {
  tone?: Tone;
  icon?: LucideIcon;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium',
        TONE_CLASS[tone],
        className
      )}
    >
      {Icon && <Icon className="h-3 w-3" aria-hidden="true" />}
      {children}
    </span>
  );
}

/** Page shell: title, one-line description and actions, then the content. */
export function AdminPage({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('mx-auto w-full max-w-7xl space-y-6 p-4 md:p-8', className)}>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

/** Icon in a tinted square, used in card titles. */
export function IconChip({ icon: Icon, tone = 'neutral' }: { icon: LucideIcon; tone?: Tone }) {
  return (
    <span
      className={cn(
        'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
        TONE_CLASS[tone]
      )}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
    </span>
  );
}

/** Card with an icon chip, title, description and optional actions. */
export function AdminCard({
  title,
  description,
  icon,
  tone = 'neutral',
  actions,
  children,
  className,
  contentClassName,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: LucideIcon;
  tone?: Tone;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <Card className={cn('min-w-0 gap-4', className)}>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="flex min-w-0 items-start gap-3">
          {icon && <IconChip icon={icon} tone={tone} />}
          <div className="min-w-0 space-y-0.5">
            <h2 className="text-base font-semibold leading-tight">{title}</h2>
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
          </div>
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </CardHeader>
      {children !== undefined && <CardContent className={contentClassName}>{children}</CardContent>}
    </Card>
  );
}

/** A headline number: label, value, optional note and footer (delta, sparkline). */
export function KpiTile({
  label,
  value,
  note,
  icon: Icon,
  footer,
  className,
  testId,
}: {
  label: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  icon?: LucideIcon;
  footer?: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      className={cn('min-w-0 space-y-1.5 rounded-xl border bg-card p-4 shadow-sm', className)}
      data-testid={testId}
    >
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate">{label}</span>
        {Icon && <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />}
      </div>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </div>
      {footer}
    </div>
  );
}

/** Percent change versus the previous period; invert when lower is better. */
export function DeltaPill({ change, invert = false }: { change: number | null; invert?: boolean }) {
  if (change === null || !Number.isFinite(change)) {
    return (
      <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
        <Trans>no earlier data</Trans>
      </span>
    );
  }
  const raw = change > 0.5 ? 'up' : change < -0.5 ? 'down' : 'flat';
  const good = invert ? raw === 'down' : raw === 'up';
  const bad = invert ? raw === 'up' : raw === 'down';
  const arrow = raw === 'up' ? '▲' : raw === 'down' ? '▼' : '■';
  const value = `${arrow} ${Math.abs(change).toFixed(0)}%`;
  return (
    <span
      className={cn(
        'rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums',
        good && TONE_CLASS.green,
        bad && TONE_CLASS.red,
        !good && !bad && TONE_CLASS.neutral
      )}
    >
      <Trans>{value} vs previous</Trans>
    </span>
  );
}

/** Centered muted message for an empty list or chart. */
export function EmptyState({ icon: Icon, children }: { icon?: LucideIcon; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed py-10 text-center text-sm text-muted-foreground">
      {Icon && <Icon className="h-5 w-5" aria-hidden="true" />}
      <div>{children}</div>
    </div>
  );
}
