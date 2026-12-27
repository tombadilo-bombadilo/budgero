/**
 * The sync format of the op being applied, for services whose result changed
 * for calls of a newer format (docs/data-format-versioning.md).
 *
 * The op layer pins the format each call was sent with while it runs, on
 * every device, the originating one included. A rule introduced in format N
 * asks `appliesFormat(N)`: a call saved before it (or sent without it) then
 * gives the result it always gave, so all devices agree. Outside an op
 * (direct service calls, previews, imports) every rule applies.
 */

/**
 * Format 11: a split line that pays an on-budget loan or mortgage counts as
 * spending in the loan's linked category (see SplitService.applyLoanLines).
 */
export const LOAN_SPLIT_FORMAT = 11;

/** Active pins, newest last; each call removes its own (as runAtClock does). */
const pins: { format: number }[] = [];

/** Whether the rules of `format` apply to what runs now. */
export function appliesFormat(format: number): boolean {
  const top = pins[pins.length - 1];
  return !top || top.format >= format;
}

/** Runs `fn` as an op sent with `format`; for an async `fn`, until it settles. */
export function runAtFormat<T>(format: number, fn: () => T): T {
  const pin = { format };
  pins.push(pin);
  const release = () => {
    const index = pins.lastIndexOf(pin);
    if (index !== -1) pins.splice(index, 1);
  };
  let settlesLater = false;
  try {
    const result = fn();
    if (result instanceof Promise) {
      settlesLater = true;
      return result.finally(release) as T;
    }
    return result;
  } finally {
    if (!settlesLater) release();
  }
}

/** The pin as a service object (Services.mutationFormat), for the op layer. */
export const serviceMutationFormat = { runAt: runAtFormat };
