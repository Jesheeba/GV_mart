# PLAN — Sale cancellation + full refund (2026-12-02)

Branch `feat/sale-return`. Worktree `_local_only/worktrees/sale-return`, base origin/main 6885298. The previous plan (audit gap fixes) is in git history.

## 1. Goal and scope
- Let the shop cancel a completed (even delivered) sale. The customer gets back the amount paid, less any deductions the master sets (usage, travel, installation, damage). The refund is deducted from Accounts in the month it happens. Everything the sale set up is undone: warranty, AMC, visits, stock, points, incentives and payment tasks. The record is kept in Returns.
- For: master (approves and refunds) and sales admin (requests).
- Out of scope (phase 2, after this ships):
  - partial return of one line or part of the quantity;
  - replacing a product, or swapping it for a different one;
  - cancelling technician service bills and rent bills;
  - WhatsApp messages to the customer.

## 2. Project memory respected
- DB writes only on "go apply". Each migration is rehearsed in a rolled-back transaction ending in RAISE. The enum file is applied and committed first.
- Invoice write lock (audit item 7): the new writes go only through SECURITY DEFINER RPCs.
- When a live function is redefined, the body is copied from the LIVE definition (`pg_get_functiondef`) and md5-pinned before applying.
- `DROP FUNCTION` re-grants execute. EXECUTE is revoked from anon on new functions.
- Worktree-only git. `database.ts` is hand-patched. Nothing goes to main without your word.
- D4 (2026-12-01) said the Returns page stays; this plan builds on it.

## 3. Feature
- `features/sale-cancellation.md` holds the design, impact map, edge cases and acceptance criteria.

## 4. Build order
| Step | What | Needs go apply |
|---|---|---|
| C1 | Dropped (2026-12-02): the pick-up is a task, so no enum change | — |
| C2 | Migration B: `sale_cancellations`, the new columns, the 4 RPCs, payment-RPC guards, outstanding readers. SQL tests for acceptance criteria 1–7, 10, 11 | yes |
| C3 | Migration C: report functions (KPI, P&L, sales/service, product sales, customer totals), attributed sales, voided-warranty readers. SQL tests for criteria 8–9 | yes |
| C4 | App: invoice page cancel dialog + stamp + credit note print; Returns "Cancellations" tab; badges; report lines; pick-up/service tasks. Vitest + tsc + build | no |
| C5 | Regression: full vitest suite, report parity tests, rolled-back SQL suite | — |

- Each step gets its own commit (`feat(sale-cancellation): …`) and stops for your review, the same as before.

## 5. Decisions (owner, 2026-12-02), see MEMORY.md
- Refund-month accounting; sales admin requests and master approves; incentives reversed; pick-up is a tick on each cancel.
