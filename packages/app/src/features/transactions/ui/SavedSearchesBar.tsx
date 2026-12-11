import { Trans, useLingui } from '@lingui/react/macro';
import { useState, type FormEvent } from 'react';
import { Bookmark, BookmarkPlus, MoreHorizontal, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@shared/ui/button';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@shared/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/ui/dropdown-menu';
import { cn } from '@shared/lib/utils';
import { useSavedSearches } from '@features/transactions/api/useSavedSearches';
import {
  SAVED_SEARCH_NAME_MAX,
  newSavedSearchId,
  sameSearchQuery,
  suggestSavedSearchName,
  type SavedSearch,
} from '@features/transactions/lib/saved-searches';

interface SavedSearchesBarProps {
  budgetId: number | null | undefined;
  /** The text in the search box. */
  searchQuery: string;
  /** Puts a saved search into the search box. */
  onApply: (query: string) => void;
}

type NameDialog = { mode: 'save'; query: string } | { mode: 'rename'; search: SavedSearch } | null;

/**
 * Saved searches of the budget as chips under the register's search box: tap
 * one to run it again, tap it again to clear the search. "Save search" keeps
 * the current search under a name.
 */
export function SavedSearchesBar({ budgetId, searchQuery, onApply }: SavedSearchesBarProps) {
  const { t } = useLingui();
  const { searches, save, remove } = useSavedSearches(budgetId);
  const [dialog, setDialog] = useState<NameDialog>(null);

  const query = searchQuery.trim();
  const current = query ? searches.find((s) => sameSearchQuery(s.query, query)) : undefined;
  const canSave = Boolean(query) && !current;

  if (searches.length === 0 && !canSave) return null;

  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      role="group"
      aria-label={t`Saved searches`}
      data-testid="saved-searches"
    >
      {searches.length > 0 ? (
        <Bookmark className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
      ) : null}
      {searches.map((search) => {
        const active = current?.id === search.id;
        return (
          <div
            key={search.id}
            className={cn(
              'flex items-center rounded-full border text-xs transition-colors',
              active
                ? 'border-primary/50 bg-primary/10 text-primary'
                : 'border-border/70 bg-card/50 text-foreground hover:bg-muted/60'
            )}
          >
            <button
              type="button"
              className="max-w-[14rem] truncate py-1 pl-2.5 pr-1"
              aria-pressed={active}
              title={search.query}
              onClick={() => onApply(active ? '' : search.query)}
            >
              {search.name}
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="rounded-full p-1 pr-1.5 text-muted-foreground hover:text-foreground"
                  aria-label={t`Options for ${search.name}`}
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                <DropdownMenuItem onSelect={() => setDialog({ mode: 'rename', search })}>
                  <Pencil className="h-3.5 w-3.5" />
                  <Trans>Rename</Trans>
                </DropdownMenuItem>
                {query && !active ? (
                  <DropdownMenuItem onSelect={() => void save({ ...search, query })}>
                    <RefreshCw className="h-3.5 w-3.5" />
                    <Trans>Replace with the current search</Trans>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => {
                    if (active) onApply('');
                    void remove(search.id);
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <Trans>Delete</Trans>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      })}
      {canSave ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setDialog({ mode: 'save', query })}
        >
          <BookmarkPlus className="h-3.5 w-3.5" />
          <Trans>Save search</Trans>
        </Button>
      ) : null}

      <Dialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
        {dialog ? (
          <SavedSearchNameForm
            key={dialog.mode === 'rename' ? dialog.search.id : 'new'}
            dialog={dialog}
            onCancel={() => setDialog(null)}
            onSubmit={async (name) => {
              if (dialog.mode === 'rename') {
                await save({ ...dialog.search, name });
              } else {
                await save({
                  id: newSavedSearchId(),
                  name,
                  query: dialog.query,
                  createdAt: Date.now(),
                });
              }
              setDialog(null);
            }}
          />
        ) : null}
      </Dialog>
    </div>
  );
}

function SavedSearchNameForm({
  dialog,
  onCancel,
  onSubmit,
}: {
  dialog: NonNullable<NameDialog>;
  onCancel: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const { t } = useLingui();
  const [name, setName] = useState(
    dialog.mode === 'rename' ? dialog.search.name : suggestSavedSearchName(dialog.query)
  );
  const [busy, setBusy] = useState(false);
  const query = dialog.mode === 'rename' ? dialog.search.query : dialog.query;
  const trimmed = name.trim();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onSubmit(trimmed.slice(0, SAVED_SEARCH_NAME_MAX));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent className="sm:max-w-md">
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <DialogHeader>
          <DialogTitle>
            {dialog.mode === 'rename' ? <Trans>Rename search</Trans> : <Trans>Save search</Trans>}
          </DialogTitle>
          <DialogDescription>
            <Trans>
              Saved searches show under the search box in every register of this budget, for
              everyone in it.
            </Trans>
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="saved-search-name">
            <Trans>Name</Trans>
          </Label>
          <Input
            id="saved-search-name"
            value={name}
            maxLength={SAVED_SEARCH_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            placeholder={t`e.g. Uncleared this month`}
            autoFocus
          />
          <p className="break-words font-mono text-xs text-muted-foreground">{query}</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!trimmed || busy}>
            <Trans>Save</Trans>
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
