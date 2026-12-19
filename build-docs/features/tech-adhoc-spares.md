# Technician-added spares (not in inventory)

Status: BUILT 2026-12-19 on `feat/tech-adhoc-spares` (worktree `_local_only/worktrees/tech-adhoc-spares`, off main ec881ad).
Migration `20270218100000_tech_custom_spares.sql` APPLIED LIVE 2026-12-19 (owner "yes apply it"): pre-apply md5 a6d516a5…, post-apply md5 1facacab…. MERGED to main 4cc946c 2026-12-19 and live on gv-mart.vercel.app (E2E passed on the live site).

## Purpose
- A job booked as "Not in inventory" (or any job) can need a part that isn't in the Spares master. Before this, the technician could only bill catalog spares, and the invoice RPC refused anything else.
- Now the technician adds the part by name on the Spares step and types its price at the Invoice step. It is billed through the normal invoice flow, and the master sees it on the bill and gets a notification.

## Owner decisions (2026-12-19)
- The part only needs to show on the invoice with its name and amount and go through the normal flow. No separate master screen.
- The price is not approved by the master. The master just sees it (notification + bill).
- Allowed on **all jobs**, not only unlisted-product ones. The owner accepted the risk that a technician could skip the catalog and its stock deduction; the notification on every such invoice is the control.

## Architecture
- DB:
  - New column `spares.added_by_technician uuid null` (FK technicians, set null on delete).
  - `create_service_invoice` gets a new 15th parameter, `p_custom_spares jsonb DEFAULT '[]'` holding `[{name, qty, price}]`. The old 14-argument version is dropped first, so there is only one version of the function.
    - Checks before anything is written: it must be a list; name trimmed to 1–80 characters; qty 1–999; price 0–1,00,000 with at most 2 decimals.
    - It is added to the subtotal and always billed, even on a free visit, because a part outside the master can't be AMC-covered.
    - On a rework job, any custom line makes the visit paid (same rule as catalog spares).
    - For each line it writes a hidden `spares` row (`is_active false`, flagged), then `invoice_items` (`'spare'`, cost null, the usual line discount) and `service_spares_used`. **No stock movement.**
    - One `notifications` row per invoice: role operation_admin (reaches master), type `custom_spare_billed`, with technician, count, ₹ total, customer, and the short ticket and bill numbers.
- App:
  - `src/lib/customSpares.ts`: the limits and parsing, mirroring the server.
  - `SpareSelectStep`: an "Add" button, plus an "Add "<search>" as a spare not in inventory" option under search results. Added lines get a badge and a qty box. They live in their own `customSpares` state, so they never seed SOP steps.
  - `OnSiteVisitPage`: a price box per custom line on the Invoice step. Create Invoice stays disabled until every line has a valid price. Totals include them. The draft key `customSpares` is optional.
  - Outbox payload `customSpares`, deliberately NOT in `OUTBOX_REQUIRED_FIELDS`, because older queued jobs must still replay. `sync.ts` sends `p_custom_spares` and falls back to `[]` when the key is missing.
  - `listSpares` (Masters) and `listCatalogForLinking` (suppliers) filter out `added_by_technician is null` rows. Technician search and the handover picker already filter on `is_active`.

## Impact map
- `create_service_invoice`: the signature changes. Callers are `sync.ts` (named args) and `database.ts` (hand-patched). Old SQL tests that pin the 14-argument signature (`onsite_part_payment.test.sql` and earlier) only hold for their own migration.
- Readers of `invoice_items` (InvoicePage, sales/quotations name maps, ~20 report RPCs) join to spares by id and get the name for free.
- Margin reports count `cost null/0` lines as `missing_cost_lines`, so they aren't shown at 100% margin.
- `spares` audit trigger: logs the insert. It doesn't check roles, and the function is SECURITY DEFINER.
- Stock (`inventory`, `technician_stock_levels`, `inventory_movements`): untouched by custom lines.
- Rollback: `rollbacks/20270218100000_tech_custom_spares.rollback.sql` restores the 14-argument function and drops the column. Already-billed hidden rows stay, but would then show in the Masters list as inactive.

## Edge cases
- Offline: the lines ride inside the queued invoice job, and the rows are created server-side. A replay on a completed visit returns early, so no duplicate rows.
- The same name used on many jobs gets one row each. That's deliberate, because the price belongs to the job. Merging is out of scope.
- An invalid line is refused before any write, so nothing is billed. The UI blocks it first.

## Acceptance criteria → tests
1. Add a named spare not in inventory, set qty, price it at Invoice; the total includes it → `customSpares.test.ts` (total/payload), `SpareSelectStep.custom.test.ts`, SQL AC1.
2. (changed by the owner: all jobs) The option shows on any job → `SpareSelectStep.custom.test.ts`.
3. No stock is touched; no "insufficient stock" error → SQL AC3.
4. Invalid name/qty/price blocks the UI and is refused by the RPC → `customSpares.test.ts` AC4, SQL AC4 (11 bad payloads).
5. The master sees the line on the bill and gets one notification → SQL AC5.
6. Never shown in catalog lists → `customSpares.test.ts` AC6.
7. Old payloads still sync → `customSpares.test.ts` AC7, SQL AC7.

## Known limitation (owner 2026-12-19: leave as is)
- The `custom_spare_billed` alert goes to role operation_admin. The master's Notifications page and bell query only `role = <own role>`, so the master doesn't see it (RLS would allow it). This matches 127 other operation_admin alerts. The master sees the lines on the invoice and the ticket.

## Out of scope
- Price approval, merging into catalog spares, and a "Technician-added" Masters screen.
