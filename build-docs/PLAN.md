# PLAN — 2026-12-07: Phase C — Used stock (per-unit tracking, refurbishment, resale)

Feature doc: `features/used-stock.md` (owner decisions, architecture, impact map, edge cases, acceptance criteria).
Phases A (convert to sale) and B (old-unit exchange) are shipped; this completes `features/service-to-sale.md`'s plan.

## Build order
1. **C1 DB:** settings column, used_units + events + parts, trade-in trigger, 7 RPCs, 2 sale-cancellation triggers. Rehearsal (rolled back, ends in RAISE) → owner "go apply".
2. **C2 App:** Used stock page + Sell dialog, bill line, Settings field, tests.
Main only on the owner's word. Memory respected: no DB write without "go apply"; worktree only; no 2nd FK between the same tables; other sessions' functions not re-issued.

---

# PLAN — 2026-12-02: Technician day flow (pass job, breaks, dispatch tick, timer, assignment fixes)
# PLAN — Product serial numbers on the bill, tied to warranty (2026-12-07)

Branch `feat/serial-numbers`, worktree `_local_only/worktrees/serial-numbers`, based on `feat/old-unit-exchange` c0b0ebc (includes main 1d6517e) (its `create_sale` is the LIVE one, md5 28a88aee…, and it is not on main yet). Previous plans are in git history.

Feature docs: `features/serial-at-sale.md` (S1+S2), `features/barcode-scan.md` (S3), `features/serial-add-later.md` (S4+S5).

## 1. Goal and scope
At billing, staff can record the serial number of each product unit sold. Each serial sits on that unit's warranty, so a complaint, visit or claim can be traced to the exact unit. Serials can be skipped (Yes/No), typed, or scanned from the box barcode (handheld scanner or phone camera) and are filled into the box automatically.
- Out of scope: serials for spares, gifts, AMC-only sales, service bills; serial-level stock (stock stays quantity-only); serials on quotations; finding a complaint's warranty by serial (later); the customer app's own QR register flow (unchanged).

## 2. Findings (code + migrations, 2026-12-07)
- `warranties.serial_no text` already exists and the Warranty list already shows it. Only the customer app's `register_product_via_qr` fills it. **`create_sale` never does.**
- `create_sale` makes **one warranty per invoice line, not per unit**. Qty 3 means 1 warranty and 1 set of 3-monthly visits.
- Sale cancellation voids warranties by `invoice_id` (`voided_at`), so per-unit warranties are voided correctly with no change.
- `invoice_items` has no serial column. `InvoicePage` already reads the sale's warranties.
- No scanner library is installed, and the Android manifest has **no CAMERA permission**, so phone-camera scanning in the Android app needs **one new APK**. An OTA update can't add a permission.
- Technicians never create product bills (only `sell_amc_plan_onsite` and service bills). They **do** handle the unit at delivery/installation tickets.

## 3. Decisions
| # | Question | Decision |
|---|---|---|
| D1 | Qty > 1 | **Owner: 1 warranty per unit.** Qty 2 creates 2 warranties, 2 serials and 2 sets of scheduled visits. One "N warranties registered" notification per line (not N). |
| D2 | Scanner | **Owner: both.** A handheld USB/Bluetooth scanner types into the box like a keyboard. Phone camera uses one JS scanner (lazy-loaded) on web and in the app, plus the CAMERA permission, which means one new APK. |
| D3 | Skip | One "Add serial numbers?" dropdown per sale (Not set / Yes / No, project convention), shown only when a product line has Warranty ticked. Yes shows one box per unit. Boxes may stay blank, and Review shows "2 of 3 entered". No skips. |
| D4 | Add later | **Owner: yes.** Added on the warranty (not the invoice, which stays write-locked). The invoice page and reprint show the warranty's current serials. |
| D5 | Who adds serials later | **Owner (2026-12-07): master + sales person (sales_admin) + the technician on the delivery/installation job.** Technicians fill empty serials only. operation_admin is NOT included (owner named only these). |
| D6 | Serial only with warranty | Serial boxes appear only on lines with Warranty ticked (it is stored on the warranty). A no-warranty line gets no serial. |
| D7 | Duplicates | One serial can't be on two active warranties in the org (case-insensitive, voided ones excluded), enforced by a DB unique index and the same check in the RPCs. This also refuses duplicates inside one cart. |

## 4. Memory respected
- Check-before-build: reuses `warranties.serial_no`, the warranty visits, cancellation voiding, `InvoicePage`'s warranty read, and the Not-set choice dropdown. No new serial table.
- DB: md5-pinned `create_sale` re-issue on live 28a88aee…. Rehearsal ends in RAISE. Rollback goes in `supabase/rollbacks`. **No DB write until "go apply".** Worktree only.
- Merge order: this branch carries old-unit-exchange screens, so it reaches main together with (or after) `feat/old-unit-exchange`.

## 5. Build order (each: doc → DB rehearsal → "go apply" → app → tests → commit → main on the owner's word)
1. **S1 — DB:** per-unit warranties, `product_items[].serials` in `create_sale`, unique index, `set_warranty_serial` RPC.
2. **S2 — New Sale:** Yes/No, serial boxes per unit, handheld-scanner Enter handling, Review count. **Built 2026-12-08 (branch).**
3. **S3 — Camera scan:** shared scan button and CAMERA permission. New APK after this.
4. **S4 — Office "add later":** Warranty list search by serial + "Add serial", invoice page/print shows serials.
5. **S5 — Technician:** scan serials on delivery/installation jobs (RPC permission already in S1).

Plan approved by owner 2026-12-07.

## 6. Open
- Live baseline 2026-12-07: 4 warranties, 0 with serial, 0 duplicates.
- Reports that count warranties (`reportsInsights.ts`) will count units, not lines, from now on. This is intended under D1.
