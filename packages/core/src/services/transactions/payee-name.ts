export interface NormalizePayeeOptions {
  /** Keep trailing reference numbers, dates and codes ("Tesco 2284" stays "tesco 2284"). */
  keepCodes?: boolean;
}

const APOSTROPHES = /['’‘`´]/gu;
const COMBINING_ACCENTS = /[\u0300-\u036f]/gu;
/** " 2284", " AB1234", " #12", " no. 4411", " 12/03" or " 12.03.2026" at the end of the name. */
const TRAILING_REFERENCE =
  /\s+(?:\p{N}{3,}|(?=\p{L}*\p{N})[\p{L}\p{N}]{5,}|#\s*[\p{L}-]*\p{N}[\p{L}\p{N}-]*|(?:no|nr|ref)[.:]?\s*\d+|\d{1,4}[./-]\d{1,2}(?:[./-]\d{1,4})?)\s*$/u;
const HAS_DIGIT = /\p{N}/u;
const ONLY_DIGITS = /^\p{N}+$/u;

/** A store number, card tail or booking code; short numbers belong to names ("Studio 54"). */
function isCode(token: string): boolean {
  if (ONLY_DIGITS.test(token)) return token.length >= 3;
  return token.length >= 5 && HAS_DIGIT.test(token);
}

/**
 * Key under which spellings of one payee compare equal: case, accents,
 * punctuation and spacing are ignored, and so are the ids banks append
 * ("TESCO STORES 2284", "Tesco Stores #17" and "tesco-stores" all give
 * "tesco stores"). The first word is always kept, so only a name without any
 * letter or digit gives ''. A comparison key, never a display name.
 */
export function normalizePayeeName(name: string, options: NormalizePayeeOptions = {}): string {
  let text = (name ?? '').normalize('NFKD').replace(COMBINING_ACCENTS, '').normalize('NFC');
  text = text.toLowerCase().replace(APOSTROPHES, '').trim();
  if (!options.keepCodes) {
    for (let next = text.replace(TRAILING_REFERENCE, ''); next !== text;) {
      text = next;
      next = text.replace(TRAILING_REFERENCE, '');
    }
  }
  const tokens = text.split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
  if (!options.keepCodes) {
    while (tokens.length > 1 && isCode(tokens[tokens.length - 1])) tokens.pop();
  }
  return tokens.join(' ');
}
