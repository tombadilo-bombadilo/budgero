import { normalizePayeeName, type PayeeListItem } from '@budgero/core/browser';

export type PayeeVariant = Pick<PayeeListItem, 'Name' | 'UsageCount'>;

export interface SimilarPayeeGroup {
  /** Stable while the group's names stay the same. */
  key: string;
  /** A clean name for all of them. */
  suggestedName: string;
  /** Most used first. */
  variants: PayeeVariant[];
}

/** "https://", "www." and the ".com", ".co.uk", ".de/path" at the end of a web address. */
const URL_PREFIX = /(?:https?:\/\/)?(?:www\.)?/iu.source;
const WEB_ADDRESS = new RegExp(
  `(^|[\\s*])${URL_PREFIX}([\\p{L}\\p{N}][\\p{L}\\p{N}.-]*?)\\.(?:com?|net|org|io|app|shop|store|info|biz|online|eu|[a-z]{2})(?:\\.[a-z]{2})?(?:/\\S*)?(?=$|[\\s*])`,
  'giu'
);
const LEADING_WWW = /(^|[\s*])(?:https?:\/\/)?www\./giu;
/** Transfers name their account: "Transfer : Savings 1234" and "… 5678" are different things. */
const TRANSFER = /^transfer\b/iu;

function stripWebAddress(name: string): string {
  return name.replace(WEB_ADDRESS, '$1$2').replace(LEADING_WWW, '$1');
}

/** A reference, card tail or booking code; short numbers belong to names ("Studio 54"). */
function isCode(word: string): boolean {
  const bare = word.replace(/[^\p{L}\p{N}]/gu, '');
  if (/^\p{N}+$/u.test(bare)) return bare.length >= 3;
  return bare.length >= 5 && /\p{N}/u.test(bare);
}

/** Payees with the same key look like the same merchant; '' = nothing to compare. */
export function similarPayeeKey(name: string): string {
  if (TRANSFER.test(name.trim())) return '';
  const words = normalizePayeeName(stripWebAddress(name)).split(' ');
  // Spaces are ignored too: "toystore.com" is "Toy Store".
  const key = words.filter((word, index) => index === 0 || !isCode(word)).join('');
  return key.length >= 2 && /\p{L}/u.test(key) ? key : '';
}

/** The name without its web address parts and codes, in its own spelling. */
export function cleanPayeeName(name: string): string {
  const words = stripWebAddress(name.trim())
    .split(/[\s*#]+/u)
    .filter(Boolean);
  const cleaned = words
    .filter((word, index) => index === 0 || !isCode(word))
    .join(' ')
    .replace(/[\s.,:;/_-]+$/u, '');
  if (!cleaned) return name.trim();
  // From a web address or a lower-case booking text: at least start it like a name.
  return cleaned === cleaned.toLowerCase()
    ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
    : cleaned;
}

/** Mixed case reads as a name; "SPOTIFY" and "spotify" are how banks write it. */
function isMixedCase(name: string): boolean {
  return name !== name.toUpperCase() && name.slice(1) !== name.slice(1).toUpperCase();
}

/** The best name for payees that become one. */
export function suggestPayeeName(variants: readonly PayeeVariant[]): string {
  const uses = new Map<string, number>();
  for (const { Name, UsageCount } of variants) {
    const clean = cleanPayeeName(Name);
    uses.set(clean, (uses.get(clean) ?? 0) + UsageCount);
  }
  // A name that is clean as it stands: someone wrote it that way ("Toy Store").
  const isOwnName = (name: string) => variants.some((variant) => variant.Name === name);
  return [...uses.entries()].sort(
    ([a, usesA], [b, usesB]) =>
      Number(isMixedCase(b)) - Number(isMixedCase(a)) ||
      Number(isOwnName(b)) - Number(isOwnName(a)) ||
      usesB - usesA ||
      a.length - b.length ||
      a.localeCompare(b)
  )[0][0];
}

/** The existing payee called `target` that is not one of `names`: a merge would include it too. */
export function findPayeeOutside(
  payees: readonly PayeeVariant[],
  names: readonly string[],
  target: string
): string | undefined {
  const wanted = target.trim().toLowerCase();
  if (!wanted || names.some((name) => name.toLowerCase() === wanted)) return undefined;
  return payees.find((payee) => payee.Name.toLowerCase() === wanted)?.Name;
}

/** Payees that look like the same merchant under different names, most used groups first. */
export function findSimilarPayees(payees: readonly PayeeVariant[]): SimilarPayeeGroup[] {
  const byKey = new Map<string, PayeeVariant[]>();
  for (const payee of payees) {
    const key = similarPayeeKey(payee.Name);
    if (!key) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), payee]);
  }
  const usage = (variants: readonly PayeeVariant[]) =>
    variants.reduce((sum, variant) => sum + variant.UsageCount, 0);
  return [...byKey.entries()]
    .filter(([, variants]) => variants.length > 1)
    .map(([key, variants]) => ({
      key,
      suggestedName: suggestPayeeName(variants),
      variants: [...variants].sort(
        (a, b) => b.UsageCount - a.UsageCount || a.Name.localeCompare(b.Name)
      ),
    }))
    .sort((a, b) => usage(b.variants) - usage(a.variants) || a.key.localeCompare(b.key));
}
