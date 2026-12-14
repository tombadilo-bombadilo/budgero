import { Trans, useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { Search, ChevronUp, ChevronDown, RotateCcw } from 'lucide-react';
import { Button } from '@shared/ui/button';
import { Input } from '@shared/ui/input';
import { cn } from '@shared/lib/utils';

interface SearchAndFilterControlsProps {
  searchTerm: string;
  onSearchChange: (value: string) => void;
  /** The budget view menu (BudgetViewMenu); nothing shows when null. */
  viewMenu?: ReactNode;
  collapsedGroups: Set<string>;
  onToggleAllGroups: () => void;
  hideSearch?: boolean;
  hideCollapseButton?: boolean;
  hideFilter?: boolean;
  onResetOrder?: () => void;
  hideResetOrder?: boolean;
  disableSticky?: boolean;
  extraButtons?: ReactNode;
  /** Optional accessory rendered right beside the category filter select (e.g. mobile round + button). */
  filterTrailing?: ReactNode;
  inlineFilterOnDesktop?: boolean;
}

export function SearchAndFilterControls({
  searchTerm,
  onSearchChange,
  viewMenu,
  collapsedGroups,
  onToggleAllGroups,
  hideSearch = false,
  hideCollapseButton = false,
  hideFilter = false,
  onResetOrder,
  hideResetOrder = false,
  disableSticky = false,
  extraButtons,
  filterTrailing,
  inlineFilterOnDesktop = false,
}: SearchAndFilterControlsProps) {
  const { t } = useLingui();

  if (hideSearch && hideCollapseButton && hideFilter) {
    return null;
  }

  const filterSelect =
    !hideFilter && (viewMenu || filterTrailing) ? (
      <div
        className={cn(
          'flex w-full min-w-0 items-center gap-1.5',
          inlineFilterOnDesktop && 'lg:w-auto lg:flex-none'
        )}
      >
        {viewMenu && (
          <div
            className={cn(
              'min-w-0 flex-1',
              inlineFilterOnDesktop && 'lg:w-auto lg:min-w-[150px] lg:max-w-[220px] lg:flex-none'
            )}
          >
            {viewMenu}
          </div>
        )}
        {filterTrailing}
      </div>
    ) : null;

  return (
    <div className={cn('space-y-2', inlineFilterOnDesktop && 'lg:space-y-0')}>
      {/* Search and Collapse Controls */}
      {(!hideSearch || !hideCollapseButton || (inlineFilterOnDesktop && !hideFilter)) && (
        <div
          className={cn(
            'pb-2',
            !disableSticky &&
              'sticky top-0 z-10 border-b border-border/50 bg-card/80 backdrop-blur-md',
            inlineFilterOnDesktop && 'lg:pb-0'
          )}
        >
          <div
            className={cn(
              'flex items-center gap-1.5',
              inlineFilterOnDesktop && 'flex-wrap lg:flex-nowrap lg:items-center'
            )}
          >
            {/* Search Bar */}
            {!hideSearch && (
              <div className="group relative min-w-[160px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground transition-colors group-focus-within:text-foreground" />
                <Input
                  placeholder={t`Search categories...`}
                  value={searchTerm}
                  onChange={(e) => onSearchChange(e.target.value)}
                  className="h-8 rounded-lg border-transparent bg-muted/50 pl-8 pr-3 text-sm shadow-none transition-colors focus-visible:border-ring focus-visible:bg-background"
                />
              </div>
            )}

            {/* Collapse/Expand All Button */}
            {!hideCollapseButton && (
              <Button
                variant="outline"
                size="sm"
                onClick={onToggleAllGroups}
                className="h-8 shrink-0 gap-1.5 whitespace-nowrap rounded-lg border-border/70 bg-card/50 px-2.5 text-xs font-medium text-muted-foreground shadow-none hover:bg-muted/60 hover:text-foreground"
                title={collapsedGroups.size === 0 ? t`Collapse all groups` : t`Expand all groups`}
              >
                {collapsedGroups.size === 0 ? (
                  <>
                    <ChevronUp className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">
                      <Trans>Collapse</Trans>
                    </span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">
                      <Trans>Expand</Trans>
                    </span>
                  </>
                )}
              </Button>
            )}

            {/* Reset Order Button */}
            {!hideResetOrder && onResetOrder && (
              <Button
                variant="outline"
                size="sm"
                onClick={onResetOrder}
                className="h-8 w-8 shrink-0 rounded-lg border-border/70 bg-card/50 p-0 text-muted-foreground shadow-none hover:bg-muted/60 hover:text-foreground"
                title={t`Reset to default order`}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Button>
            )}

            {extraButtons}

            {inlineFilterOnDesktop ? filterSelect : null}
          </div>
        </div>
      )}

      {/* Filter Select */}
      {!inlineFilterOnDesktop ? filterSelect : null}
    </div>
  );
}
