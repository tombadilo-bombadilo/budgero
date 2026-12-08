/**
 * Monthly (YNAB-style) Ready to Assign: the part of money assigned in later
 * months that is taken out of month M's Ready to Assign.
 *
 * `leftover` is everything through M (income, assignments, transfers, prior
 * cash overspending ...); `assignedAfter` is the net total assigned in every
 * month after M. The deduction is capped at what M has left over and never
 * negative, so assigning ahead can drive earlier months to zero but not below,
 * and taking money back in a later month never raises M. The next month starts
 * from `leftover`, not from the reduced figure; any excess shows as negative
 * Ready to Assign in the month it was assigned.
 *
 * Verified against YNAB's months endpoints and web UI on 2026-12-08 (Budgero
 * audit ynab-rta-future-fix-2026-12-08.md). YNAB's full plan export
 * (`GET /plans/{id}`) reports `leftover` as `months[].to_be_budgeted`.
 */
export function futureAssignmentDeduction(leftover: number, assignedAfter: number): number {
  return Math.min(Math.max(0, assignedAfter), Math.max(0, leftover));
}
