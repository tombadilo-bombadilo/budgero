# YNAB observations: money assigned in later months

Captured through YNAB's API on December 8, 2026 (current month: December 2026) from a plan used only for parity tests. Every expected value is a YNAB response, not a value calculated by Budgero. Names and identifiers were replaced; amounts are as YNAB had them (RSD, 2 decimals).

For each step the capture recorded two YNAB values per month:

- `to_be_budgeted`: the plan export (`GET /plans/{id}`, `months[]`). It is Ready to Assign **before** money assigned in later months is taken out.
- `shown_to_be_budgeted`: the months endpoint (`GET /plans/{id}/months`). It is Ready to Assign as YNAB's web app shows it, with "Assigned in Future" taken out. The web app showed the same values (screenshots in the 2026-12-08 audit).

The difference between the two is YNAB's "Assigned in Future" line, so the test checks Budgero's `futureAssignments` against it.

## Rule (all captures agree)

For month M: `leftover(M)` = everything through M (income, assignments, transfers, last month's cash overspending, ...). `assignedAfter(M)` = net total assigned in every month after M, past months included.

```
Ready to Assign(M) = leftover(M) − min(max(0, assignedAfter(M)), max(0, leftover(M)))
```

The next month starts from `leftover(M)`, not from the reduced value. An excess shows as negative only in the month it was assigned. A net negative later assignment never raises a month.

## How the fixture was reduced

History before September 2026 was left out. A temporary assignment in September (removed afterwards) set YNAB's September leftover to 5,000.00; the fixture replaces September's inflow with one 5,000.00 inflow, so every month from September on has YNAB's exact values. A monthly inflow of 103,792.00 lands on the 3rd of each month. Categories: Celebrations and Therapy (group "Going Out"), Rent (group "Housing"), and the Card payment category. Accounts: Checking (cash) and Card (credit card, empty until case g).

## Cases (values in thousands: export / shown)

| Case | What changed in YNAB | Sep | Oct | Nov | Dec | Jan | Feb |
|---|---|---|---|---|---|---|---|
| s01 | baseline | 5 / 5 | 108.8 / 108.8 | 212.6 / 212.6 | 316.4 / 316.4 | 316.4 / 316.4 | 316.4 / 316.4 |
| s02 (a) | Celebrations Jan +50,000 (less than available) | 5 / 0 | 108.8 / 58.8 | 212.6 / 162.6 | 316.4 / 266.4 | 266.4 / 266.4 | 266.4 / 266.4 |
| s03 (b) | Celebrations Jan 400,000 (more than available) | 5 / 0 | 108.8 / 0 | 212.6 / 0 | 316.4 / 0 | −83.6 / −83.6 | −83.6 / −83.6 |
| s04 (f) | Celebrations Jan 250,000: December's inflow covers part | 5 / 0 | 108.8 / 0 | 212.6 / 0 | 316.4 / 66.4 | 66.4 / 66.4 | 66.4 / 66.4 |
| s05 (c) | Jan 50,000 and Feb 70,000 | 5 / 0 | 108.8 / 0 | 212.6 / 92.6 | 316.4 / 196.4 | 266.4 / 196.4 | 196.4 / 196.4 |
| s06 (d) | Nov 40,000 and Dec 30,000 (past and current month) | 5 / 0 | 108.8 / 38.8 | 172.6 / 142.6 | 246.4 / 246.4 | 246.4 / 246.4 | 246.4 / 246.4 |
| s07 (d) | s06 plus Jan 20,000 | 5 / 0 | 108.8 / 18.8 | 172.6 / 122.6 | 246.4 / 226.4 | 226.4 / 226.4 | 226.4 / 226.4 |
| s08 | s06 plus Jan −10,000 (money taken back) | 5 / 0 | 108.8 / 48.8 | 172.6 / 152.6 | 246.4 / 246.4 | 256.4 / 256.4 | 256.4 / 256.4 |
| s09 (e) | cash overspending 150,000 in Nov (Therapy), Jan 100,000 | 5 / 0 | 108.8 / 8.8 | 212.6 / 112.6 | 166.4 / 66.4 | 66.4 / 66.4 | 66.4 / 66.4 |
| s10 (e) | cash overspending 300,000 in Dec (Therapy), Feb 100,000 | 5 / 0 | 108.8 / 8.8 | 212.6 / 112.6 | 316.4 / 216.4 | 16.4 / 0 | −83.6 / −83.6 |
| s11 | all removed again | as s01 | | | | | |
| s12 (g) | Rent Dec 10,000, card purchase 20,000 in Dec on Rent | 5 / 0 | 108.8 / 98.8 | 212.6 / 202.6 | 306.4 / 306.4 | 306.4 / 306.4 | 306.4 / 306.4 |
| s13 (g) | s12 plus Rent Jan 20,000 (purchase in Dec, assignment in the next month) | 5 / 0 | 108.8 / 78.8 | 212.6 / 182.6 | 306.4 / 286.4 | 286.4 / 286.4 | 286.4 / 286.4 |
| s14 (g) | s13 plus Card payment category Jan 20,000 | 5 / 0 | 108.8 / 58.8 | 212.6 / 162.6 | 306.4 / 266.4 | 266.4 / 266.4 | 266.4 / 266.4 |
| s15 (g) | s14 plus Celebrations Jan 400,000 | 5 / 0 | 108.8 / 0 | 212.6 / 0 | 306.4 / 0 | −133.6 / −133.6 | −133.6 / −133.6 |

March 2027 equals February in every case.

Notes:

- (d) Past months are reduced too: an assignment in November lowers October. YNAB does not stop at the current month.
- (e) Cash overspending in month M lowers the leftover of M+1, and the cap uses that lower leftover (s10: January is capped at 16,376.00, December is not).
- (g) Credit overspending (s12: 10,000.00 of the 20,000.00 purchase) does not lower Ready to Assign. Assignments in later months to a spending category or to a Card payment category count the same.
- YNAB does not accept future-dated transactions, so income in a month after the current one cannot be captured; s04 covers income in a later month (December) funding part of an assignment.
