# Plan: Mobile Tight layout (Planning + Accounts + Transactions)

**Status:** Implemented and QA’d on BNAB custom image; upstream PR  
**Date:** 2026-03-05  
**Decisions:** New layout **Tight** (A); **same setting** drives Planning, Accounts, and Transactions; ship via `fork` → `tombadilo-bombadilo/budgero`

---

## 1. Product intent

On a phone, Planning, Accounts, and Transactions should feel like a **calm ledger**: maximum rows on screen, always know **which group/day** you are in, and never fight chrome for vertical space.

**Tight** is a fourth option under **Settings → Appearance → Mobile Budget View**. When selected, it applies to:

1. **Planning** (`/budgeting`)
2. **Accounts** (`/accounts`)
3. **Transactions** (`/accounts/all`, `/accounts/:id` registers)

Default remains **Cards**. Desktop unchanged. Cards / Compact / Table behavior must stay identical when Tight is not selected.

---

## 2. Locked decisions

| Topic | Choice |
|-------|--------|
| Settings shape | One radio **Tight** under Mobile Budget View |
| Scope | `mobileBudgetLayout === 'tight'` gates Planning, Accounts, and Transactions on mobile |
| Logo bar | Compress when Tight **and** route is `/budgeting*` or `/accounts*` |
| Chrome under logo | **Exactly one row** until the first sticky group/day header |
| List rows | Single dense row (name + primary value); transaction payee/memo **wraps** |
| Groups / days | Sticky one-row header; smooth replace on next section |
| Transactions paging | Tight = infinite scroll (local window + server `onReachEnd`); hide page footer |
| Activity / extras | Behind expand or overflow `⋮` on mobile Tight |
| i18n | All new copy in `en\|de\|fr\|es\|nl` |
| Ship | Upstream via `fork` → official image after merge |

---

## 3. Experience story

### 3.1 Planning

```
[ MobileTopBar — compressed ]
[ ONE chrome: month | RTA | Assign | ⋮ ]
[ Group sticky ] → categories one-row …
```

Fixed-height shell + internal scroll so sticky chrome pins under the top bar.

### 3.2 Accounts list

```
[ MobileTopBar — compressed ]
[ ONE chrome: PeriodTabs | NW | ⋮ ]
[ Type group sticky e.g. Cash ] ──── total ─┤
│   Cont Tinel                    1.234,56  │
```

### 3.3 Transactions (registers)

```
[ MobileTopBar — compressed ]
[ ONE chrome: date range | Net/Bal pill | search | + | ⋮ ]
[ Day sticky e.g. Sat 5 Mar ]
│   Payee wraps across lines …        -12,34 │
│   … infinite scroll …
```

Tight registers use the same fixed-height + internal-scroll shell as Planning so date range / overview stay pinned.

---

## 4. Visual system (shared Tight tokens)

| Token / helper | Location |
|----------------|----------|
| `OPAQUE_CARD_SURFACE`, `MOBILE_TIGHT_ROW_PY`, `MOBILE_DENSE_ROW_PY` | `mobile-table-columns.ts` |
| `isDenseMobileLayout` / `isTightMobileLayout` | same |
| Sticky CSS vars | `--budget-chrome-offset`, `--accounts-chrome-offset`, `--transactions-chrome-offset` |
| Ledger row py (transactions) | `TX_TIGHT_ROW_PY` = `py-0.5 min-h-6` (denser than Planning) |

---

## 5. Implementation map

| Area | Files |
|------|-------|
| Pref + Appearance | `useUiStore.ts`, `auth.ts`, `AppearancePage.tsx`, server `user_service.go` |
| Top bar | `MobileTopBar.tsx` (`compressForTightMobile`) |
| Planning | `BudgetingPage.mobile.tsx`, `BudgetToolbar.tsx`, `CategoryGroupRow.tsx`, category row layouts |
| Accounts list | `AccountsPage.tsx`, `AccountGroupSection.tsx` |
| Registers | `AllTransactionsPage.tsx`, `AccountPage.tsx`, `AccountDateRangeControls.tsx`, `TransactionsToolbar.tsx`, `TransactionsTable.tsx`, `MobileTransactionList.tsx`, `mobile-transaction-card/*` |
| i18n | `locales/{en,de,fr,es,nl}/messages.po` |

---

## 6. Regression guarantees (non-Tight)

When `mobileBudgetLayout` is `cards` | `compact` | `table`:

- Accounts groups still render **Card** chrome (no `data-accounts-group-sticky`)
- Planning dense table layout still uses Table padding (`MOBILE_DENSE_ROW_PY`), not Tight sticky group chrome unless layout is `tight`
- Transaction cards keep multi-line header with date icon (not Tight one-line wrap header)
- Top bar is not compressed on non-Tight layouts

Automated coverage: see §8.

---

## 7. Review checklist

- [x] Planning Tight
- [x] Accounts list Tight
- [x] Transactions registers Tight (sticky dates, dense/wrapping rows, infinite scroll, pinned chrome)
- [x] Same Appearance setting; no second pref
- [x] Logo bar compressed on Accounts/Transactions when Tight
- [x] i18n for Tight description / chrome strings
- [x] Regression tests for non-Tight paths
- [ ] Upstream PR merged
- [ ] BNAB → official image after release

---

## 8. Test plan

**Automated (this PR)**

- `isDenseMobileLayout` / `isTightMobileLayout` helpers
- `AccountGroupSection`: default keeps Card; `tight` uses sticky header and hides type subtitle
- `CategoryGroupRow`: sticky attribute only when `mobileLayout === 'tight'`; table layout still dense without sticky
- `TransactionCardHeader`: default shows calendar date row; tight wraps payee without `truncate`
- Server: `mobile_budget_layout: "tight"` accepted

**Manual**

1. Tight on → Planning / Accounts / All Transactions / account register
2. Cards/Compact/Table unchanged on those surfaces
3. Language packs show Tight description
