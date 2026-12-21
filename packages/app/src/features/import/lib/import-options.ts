export const IMPORT_OPTIONS_KEY = 'importOptions';

export interface ImportOptions {
  /** Suggest categories from past transactions for rows the file gives none. */
  suggestCategories: boolean;
  /** Imported rows start cleared, and so do the existing transactions they match. */
  markCleared: boolean;
}

export const DEFAULT_IMPORT_OPTIONS: ImportOptions = {
  suggestCategories: true,
  markCleared: true,
};

/** Stored options over the defaults; anything that isn't a boolean is ignored. */
export function parseImportOptions(stored: unknown): ImportOptions {
  const options = { ...DEFAULT_IMPORT_OPTIONS };
  if (!stored || typeof stored !== 'object') return options;
  for (const key of Object.keys(options) as (keyof ImportOptions)[]) {
    const value = (stored as Record<string, unknown>)[key];
    if (typeof value === 'boolean') options[key] = value;
  }
  return options;
}
