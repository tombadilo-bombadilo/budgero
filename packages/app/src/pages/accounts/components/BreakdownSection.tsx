interface BreakdownCategory {
  label: string;
  color: string;
  value: number;
}

interface BreakdownSectionProps {
  title: string;
  total: number;
  categories: BreakdownCategory[];
  showPercent: boolean;
  formatCurrency: (value: number) => string;
  formatValue: (value: number, total: number) => string;
}

/**
 * Asset/Liability breakdown block for the accounts sidebar: header total,
 * segmented progress bar, and a per-category legend list.
 */
export function BreakdownSection({
  title,
  total,
  categories,
  showPercent,
  formatCurrency,
  formatValue,
}: BreakdownSectionProps) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">{title}</span>
        <span className="text-sm font-bold tabular-nums text-foreground sm:text-base">
          {showPercent ? '100%' : formatCurrency(total)}
        </span>
      </div>

      {/* Progress bar */}
      <div className="mb-3 h-2 w-full overflow-hidden rounded-full bg-muted">
        <div className="flex h-full">
          {categories.map((cat) => (
            <div
              key={cat.label}
              className="h-full"
              style={{
                width: `${total > 0 ? (cat.value / total) * 100 : 0}%`,
                backgroundColor: cat.color,
              }}
            />
          ))}
        </div>
      </div>

      {/* Categories list */}
      <div className="space-y-1.5 text-xs sm:text-sm">
        {categories.map((cat) => (
          <div key={cat.label} className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div
                className="size-2.5 shrink-0 rounded-sm"
                style={{ backgroundColor: cat.color }}
              />
              <span className="truncate text-muted-foreground">{cat.label}</span>
            </div>
            <span className="shrink-0 font-medium tabular-nums">
              {formatValue(cat.value, total)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
