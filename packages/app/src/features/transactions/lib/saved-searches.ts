/**
 * Saved searches: named search strings for the transaction registers, one
 * list per budget (shown in every register of that budget). The search text
 * holds every filter (words, fields, dates, amounts, states), so a saved
 * search is only a name and that text.
 */

export interface SavedSearch {
  id: string;
  name: string;
  query: string;
  /** Creation time (ms), for a stable order. */
  createdAt: number;
}

export const SAVED_SEARCH_NAME_MAX = 40;
export const SAVED_SEARCH_QUERY_MAX = 500;

/** One stored search, or null when the entry is not usable. */
export function parseSavedSearch(id: string, value: unknown): SavedSearch | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const query = typeof raw.query === 'string' ? raw.query.trim() : '';
  if (!name || !query) return null;
  return {
    id,
    name: name.slice(0, SAVED_SEARCH_NAME_MAX),
    query: query.slice(0, SAVED_SEARCH_QUERY_MAX),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
  };
}

/** The stored map of searches, oldest first. */
export function parseSavedSearches(value: unknown): SavedSearch[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>)
    .map(([id, entry]) => parseSavedSearch(id, entry))
    .filter((search): search is SavedSearch => search !== null)
    .sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name));
}

export function storedSavedSearch(search: SavedSearch): Omit<SavedSearch, 'id'> {
  return {
    name: search.name.trim().slice(0, SAVED_SEARCH_NAME_MAX),
    query: search.query.trim().slice(0, SAVED_SEARCH_QUERY_MAX),
    createdAt: search.createdAt,
  };
}

/** Same search, ignoring outer and repeated spaces. */
export function sameSearchQuery(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ');
  return norm(a) === norm(b);
}

/** A starting name for a new saved search from its text. */
export function suggestSavedSearchName(query: string): string {
  const text = query.trim().replace(/\s+/g, ' ');
  return text.length <= SAVED_SEARCH_NAME_MAX
    ? text
    : `${text.slice(0, SAVED_SEARCH_NAME_MAX - 1).trimEnd()}…`;
}

export function newSavedSearchId(): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `s${Date.now().toString(36)}${random}`;
}
