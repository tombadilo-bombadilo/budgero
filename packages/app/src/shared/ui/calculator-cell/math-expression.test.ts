import { describe, it, expect } from 'vitest';
import { evaluateExpression, evaluateTextToNumber } from './calculator-utils';

/**
 * The evaluator that evaluateExpression used before it stopped relying on
 * `new Function` (the CSP forbids 'unsafe-eval'). Kept here, in test code
 * only, to check the hand-written parser gives the same results.
 */
function legacyEvaluate(expression: string): number | null {
  try {
    const sanitized = expression.replace(/\s+/g, '');
    if (!/^[0-9+\-*/().]+$/.test(sanitized)) return null;
    if (
      sanitized.includes('//') ||
      sanitized.includes('/*') ||
      sanitized.includes('*/') ||
      /[+\-*/]$/.test(sanitized)
    ) {
      return null;
    }
    if (/\/0(?![.\d])/.test(sanitized)) return null;
    const result: unknown = new Function(`return ${sanitized}`)();
    return typeof result === 'number' && isFinite(result) ? result : null;
  } catch {
    return null;
  }
}

/** A `/` where JS expects an operand starts a regex literal, which the old evaluator parsed. */
const hasRegexLiteral = (s: string): boolean => /(^|[(+\-*])\//.test(s.replace(/\s+/g, ''));

describe('evaluateExpression', () => {
  const cases: [string, number | null][] = [
    // basics and precedence
    ['1+2', 3],
    ['2+3*4', 14],
    ['(2+3)*4', 20],
    ['10-4-3', 3],
    ['100/10/2', 5],
    ['2*3/4', 1.5],
    ['8/2*4', 16],
    ['((1+2))*3', 9],
    ['0.1+0.2', 0.1 + 0.2],
    ['1.1*3', 1.1 * 3],
    // whitespace is ignored
    [' 1 + 2 ', 3],
    ['1\t*\n2', 2],
    // unary signs
    ['-5+2', -3],
    ['+5', 5],
    ['-(-1)', 1],
    ['5+-3', 2],
    ['5*-2', -10],
    ['-+1', -1],
    ['+-+-1', 1],
    ['-(2+3)*2', -10],
    ['-0', -0],
    // decimals
    ['.5+.5', 1],
    ['5.+1', 6],
    ['0.5*2', 1],
    ['1./2', 0.5],
    // exponent (JS **): right-associative, unary base not allowed
    ['2**3', 8],
    ['2**3**2', 512],
    ['(2**3)**2', 64],
    ['2**-1', 0.5],
    ['(-2)**2', 4],
    ['-2**2', null],
    ['2**-2**2', null],
    ['2***3', null],
    ['2*3**2', 18],
    ['0**0', 1],
    // ++ / -- are update operators, not double signs
    ['--1', null],
    ['5--3', null],
    ['5- -3', null],
    ['1+ +2', null],
    ['1+++2', null],
    // legacy octal / leading zeros (JS sloppy-mode literals)
    ['010+0', 8],
    ['08+0', 8],
    ['019+1', 20],
    ['09.5+0', 9.5],
    ['00.5+1', null],
    ['010.5+0', null],
    ['0+0', 0],
    // division by zero and non-finite results
    ['1/0', null],
    ['1/0+2', null],
    ['1/(0)', null],
    ['1/0.0', null],
    ['1/00', null],
    ['0/0', null],
    ['1/(1/0)', null],
    ['1/05', 0.2],
    ['1/0.5', 2],
    ['2**1024', null],
    // calls, empty parens, stray dots, malformed input
    ['2(3)', null],
    ['(1)(2)', null],
    ['1.(2)', null],
    ['()', null],
    ['(1+2', null],
    ['1+2)', null],
    ['1.2.3', null],
    ['1..2', null],
    ['(1).5', null],
    ['.', null],
    ['1+.', null],
    ['', null],
    ['   ', null],
    // rejected by the sanitizer
    ['1+', null],
    ['1+2*', null],
    ['1//2', null],
    ['1/*2*/', null],
    ['2**/3', null],
    ['1e3+1', null],
    ['abc', null],
    ['1,5+1', null],
  ];

  it.each(cases)('%j -> %s', (input, expected) => {
    const result = evaluateExpression(input);
    if (expected === null) {
      expect(result).toBeNull();
    } else {
      expect(result).toBe(expected);
    }
  });

  it('matches the old new Function evaluator on every case above', () => {
    for (const [input] of cases) {
      expect(Object.is(evaluateExpression(input), legacyEvaluate(input)), input).toBe(true);
    }
  });

  it('matches the old evaluator on generated expressions', () => {
    // Deterministic PRNG (mulberry32) so failures reproduce.
    let seed = 0x5eed;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const alphabet = '0123456789+-*/().';
    const weighted = `${alphabet}0127.+-*()`;
    let compared = 0;
    let nonNull = 0;
    for (let n = 0; n < 40000; n++) {
      const length = 1 + Math.floor(random() * 9);
      let input = '';
      for (let i = 0; i < length; i++) {
        input += weighted[Math.floor(random() * weighted.length)];
      }
      if (hasRegexLiteral(input)) continue;
      const expected = legacyEvaluate(input);
      const actual = evaluateExpression(input);
      if (!Object.is(actual, expected)) {
        throw new Error(`${input}: got ${String(actual)}, old evaluator gave ${String(expected)}`);
      }
      compared++;
      if (expected !== null) nonNull++;
    }
    expect(compared).toBeGreaterThan(30000);
    expect(nonNull).toBeGreaterThan(2000);
  });

  it('rejects regex literals that the old evaluator accepted', () => {
    // `/1/` in operand position was a RegExp; NaN ** 0 made this 1.
    expect(legacyEvaluate('(/1/)**0')).toBe(1);
    expect(evaluateExpression('(/1/)**0')).toBeNull();
  });
});

describe('evaluateTextToNumber', () => {
  it('evaluates localized expressions', () => {
    expect(evaluateTextToNumber('1.000,50 + 2,5', '.', ',')).toBe(1003);
    expect(evaluateTextToNumber('$1,200 / 4', ',', '.')).toBe(300);
  });

  it('parses plain numbers without the evaluator', () => {
    expect(evaluateTextToNumber('010', ',', '.')).toBe(10);
    expect(evaluateTextToNumber('', ',', '.')).toBeNull();
  });
});
