/**
 * Evaluates a sanitized calculator expression without `eval` / `new Function`
 * (the CSP forbids 'unsafe-eval').
 *
 * Input is what evaluateExpression lets through: only `0-9 + - * / ( ) .`,
 * no whitespace. Results match what `new Function('return ' + input)()` gave
 * for those inputs, so this follows JavaScript's rules, quirks included:
 * - precedence: unary +/- and `**` above `* /` above `+ -`; `**` is
 *   right-associative and its base may not be a unary expression (`-2**2`
 *   is an error, `(-2)**2` and `2**-2` are fine);
 * - `++` / `--` (e.g. `5--3`) are update operators on a literal: an error;
 * - a number or `)` followed by `(` is a call: an error;
 * - numeric literals: `5`, `5.`, `.5`, `5.25`; a leading zero followed by
 *   only 0-7 digits is a legacy octal literal (`010` is 8, and can't take a
 *   fraction), while `08` / `09.5` are decimal.
 * Returns null for anything that is not a valid expression.
 */

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'op'; value: '+' | '-' | '*' | '/' | '**' | '(' | ')' | '.' };

class ExpressionError extends Error {}

function fail(): never {
  throw new ExpressionError('invalid expression');
}

const isDigit = (ch: string | undefined): boolean => ch !== undefined && ch >= '0' && ch <= '9';

function readNumber(src: string, start: number): { value: number; end: number } {
  let i = start;
  while (isDigit(src[i])) i++;
  const intPart = src.slice(start, i);

  // Legacy octal literal: 0 followed by octal digits only. It ends before a
  // '.', which then starts another token (always an error here).
  if (intPart.length > 1 && intPart[0] === '0' && /^[0-7]+$/.test(intPart)) {
    return { value: Number(`0o${intPart.slice(1)}`), end: i };
  }

  if (src[i] === '.') {
    i++;
    while (isDigit(src[i])) i++;
  }
  return { value: Number(src.slice(start, i)), end: i };
}

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (isDigit(ch) || (ch === '.' && isDigit(src[i + 1]))) {
      const { value, end } = readNumber(src, i);
      tokens.push({ kind: 'num', value });
      i = end;
      continue;
    }
    const next = src[i + 1];
    if ((ch === '+' || ch === '-') && next === ch) {
      fail(); // ++ / -- update operator on a literal
    }
    if (ch === '*' && next === '*') {
      tokens.push({ kind: 'op', value: '**' });
      i += 2;
      continue;
    }
    if (
      ch === '+' ||
      ch === '-' ||
      ch === '*' ||
      ch === '/' ||
      ch === '(' ||
      ch === ')' ||
      ch === '.'
    ) {
      tokens.push({ kind: 'op', value: ch });
      i++;
      continue;
    }
    fail();
  }
  return tokens;
}

class Parser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): number {
    const value = this.additive();
    if (this.pos !== this.tokens.length) fail();
    return value;
  }

  private peekOp(): string | undefined {
    const token = this.tokens[this.pos];
    return token?.kind === 'op' ? token.value : undefined;
  }

  private additive(): number {
    let value = this.multiplicative();
    for (;;) {
      const op = this.peekOp();
      if (op !== '+' && op !== '-') return value;
      this.pos++;
      const rhs = this.multiplicative();
      value = op === '+' ? value + rhs : value - rhs;
    }
  }

  private multiplicative(): number {
    let value = this.exponent();
    for (;;) {
      const op = this.peekOp();
      if (op !== '*' && op !== '/') return value;
      this.pos++;
      const rhs = this.exponent();
      value = op === '*' ? value * rhs : value / rhs;
    }
  }

  private exponent(): number {
    const op = this.peekOp();
    if (op === '+' || op === '-') {
      const value = this.unary();
      // A unary expression can't be the base of ** without parentheses.
      if (this.peekOp() === '**') fail();
      return value;
    }
    const base = this.primary();
    if (this.peekOp() === '**') {
      this.pos++;
      return base ** this.exponent();
    }
    return base;
  }

  private unary(): number {
    const op = this.peekOp();
    if (op === '+') {
      this.pos++;
      return +this.unary();
    }
    if (op === '-') {
      this.pos++;
      return -this.unary();
    }
    return this.primary();
  }

  private primary(): number {
    const token = this.tokens[this.pos];
    let value: number;
    if (token?.kind === 'num') {
      this.pos++;
      value = token.value;
    } else if (token?.kind === 'op' && token.value === '(') {
      this.pos++;
      value = this.additive();
      if (this.peekOp() !== ')') fail();
      this.pos++;
    } else {
      fail();
    }
    // `2(3)` / `(1)(2)` is a call on a number (a TypeError in JS).
    if (this.peekOp() === '(') fail();
    return value;
  }
}

export function evaluateMathExpression(sanitized: string): number | null {
  try {
    return new Parser(tokenize(sanitized)).parse();
  } catch (error) {
    if (error instanceof ExpressionError) return null;
    throw error;
  }
}
