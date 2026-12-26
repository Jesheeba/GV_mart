# Technician stock — hand-over, use, return (2026-12-21, owner)

Builds on the live spare hand-over (`create_spare_handover`, `confirm_spare_handover`, `report_spare_handover_discrepancy`, `create_spare_return`, `technician_stock_levels`, `technician_spare_ledger`). Live usage 2026-12-21: 0 hand-overs, 0 returns, 9 spare uses fell back to the warehouse.

## Purpose
- Master / operation admin hand stock to a technician so he carries it to sites instead of going to the warehouse first.
- Everyone sees how much each technician holds; the technician sees his own.
- Using a part on a job takes it off his stock; the master's inventory goes down too.
- Unused or damaged stock goes back, signed for.

## Owner's flow vs today's code
| Owner's step | Today | Change |
|---|---|---|
| Master/ops admin enters what the technician takes | Spares only | Any inventory item (D4); step 1.1 keeps create to spares only until product/gift stock can leave a technician (sale / return) |
| Technician signs that he takes it | Yes, but stock moves before he signs; Confirm fails if admin hasn't signed yet | Admin signs on the create form; stock moves when the technician accepts (D6) |
| Technician picks the spares he holds on the job | Picker searches the whole catalogue, his stock not shown | "My stock" list first, with quantities |
| Used part comes off his stock and the master inventory | Comes off his stock (warehouse already went down at hand-over) | Master screen shows Warehouse / With technicians / Total (D1) |
| Return unused or damaged | Staff-only entry, no reason | Technician requests (Unused / Damaged + note + photo), staff receive and sign (D3) |
| Wrong quantity received | Flag only, can't be resolved | Technician enters received qty at accept; staff close the difference |

## Architecture
### DB (zero live rows in these tables, so reshaping is data-safe)
- `spare_handover_items`: add `item_type item_type not null default 'spare'`, `item_id uuid`; `spare_id` kept nullable for old readers until they move. Same for `spare_return_items`.
- `spare_handovers`: add `accepted_at`, `cancelled_at`, `cancelled_by`; status `pending → confirmed | cancelled`.
- `spare_returns`: add `status` (`requested → received | rejected`), `requested_by_technician`, `received_by`, `received_at`, `tech_sign_url`, `staff_sign_url`; `spare_return_items` add `reason` (`unused | damaged`), `note`, `photo_url`.
- RPCs (all SECURITY DEFINER, explicit role + org checks, EXECUTE revoked from anon):
  - `create_spare_handover` (re-issued): items `[{item_type, item_id, qty}]`, admin signature required, `given_by = auth.uid()`. No stock movement.
  - `accept_spare_handover(handover_id, tech_sign, lines[{item_id, received_qty}])`: own technician only; admin signature read from the row (never from the caller); moves `received_qty` warehouse → technician; difference → `received_qty` + notification to ops/master. Warehouse short → D2.
  - `cancel_spare_handover`: ops staff, pending only.
  - `request_spare_return(items[{item_type, item_id, qty, reason, note, photo_url}], tech_sign)`: own technician; qty ≤ his balance minus his other open requests.
  - `receive_spare_return(return_id, staff_sign, lines[{item_id, qty_received}])`: ops staff; technician stock −qty; unused → warehouse +qty; damaged → D3. `reject_spare_return(return_id, note)`.
  - `create_spare_return` (staff direct entry) kept, gains `reason`.
  - `resolve_handover_dispute(item_id, note)`: ops staff closes a flagged line.
  - `my_stock_ledger(from, to)`: technician's own movements (he can't read `inventory_movements`).
  - `suggest_handover_qty(technician_id)`: per spare, his last-30-days use minus current balance minus qty on his pending (not yet accepted) hand-overs (>0 only).
- `technician_spare_ledger` view: add `damaged` column.
- `create_service_invoice` (re-issued in 1.2, same signature, live md5 d6917f7b pinned): switch OFF = unchanged order (technician stock → warehouse → bill with no stock) with ONE `spare_not_own_stock` alert per bill to operation_admin + master (replaces per-line `spare_use_shortfall` / `spare_billed_no_stock` and `custom_spare_billed`); switch ON (`settings.technicians_own_stock_only`) = every catalogue spare fully covered by his stock (summed per spare) else refused naming spare + his qty, typed spares refused. Installation cap: units of the ticket's product over every visit of every installation ticket from the same sale ≤ units sold on that sale (`service_tickets.source_invoice_id`, copied from invoice_id at insert, never overwritten by billing); 1 per ticket when no sale or the product is not on it.
  - `installation_units_left(ticket)`: own technician / ops staff; cached with the job for the installation picker.

### App
- Admin Technicians → Spares → **Stock** (renamed "Technician stock"): create form (any item, search picker, "Suggest" button, admin signature), list with Pending / Confirmed / Cancelled, Returns tab with incoming requests (receive / reject), Stock tab ledger + Damaged.
- Inventory page: per item Warehouse / With technicians / Total (replaces the inert "Van" row).
- Technician: "My stock" page = balance + pending hand-overs to accept (any date) + "Return" button + own ledger. Job spare picker: "My stock" section first with quantities; warns when picking more than he holds.

## Impact map
- `create_service_invoice` (re-issued in 1.2: own-stock switch, one alert per bill, installation cap). Old SQL tests `service_bill_stock_shortfall`, `tech_custom_spares`, `spare_handover_completion_gaps` (alert type) and `installation_incentive_credits` (cap fixture) updated in the fix round.
- `settings` (new column, master-only via `settings_write_master`; technicians read it with the cached settings), `SettingsTab` Inventory card.
- `technician_spare_ledger`, `TechniciansStockLevelsTab`, `buildStockLog` (techniciansAdmin.ts), `HandoverPrintSheet`, `useTodayHandover`/`getTodayHandover` (replaced), `MySparesPage`, `SpareHandoverPage`, `SpareHandoverHistoryPage`, `ReportDiscrepancyDialog`, `SpareSelectStep`, `InventoryTable`, `services/inventory.ts` (van totals), offline outbox (`outboxContract.ts`, `sync.ts`: discrepancy op replaced by accept op; queued old ops must still replay or fail clearly), `database.ts` types, i18n en/ta.
- Notifications: new types `handover_qty_difference`, `return_requested`, `warehouse_short_at_handover`; `spare_handover_disputed` (old queued reports) kept. Each written once for role `operation_admin` AND once for role `master` (the master's Notifications page lists only role = master). Labels in `notifications.types.*` en + ta.
- `inventory_movements` reasons: accept keeps `spare_handover` (−received, technician set); D2 adds `handover_warehouse_short` (+ the part the warehouse did not have, so the log nets to what the warehouse lost). Returns (step 1.3) add `return_unused` (+qty, warehouse) and `return_damaged` (-qty, written off, warehouse untouched); old rows keep `return`. Ledger "Returned" counts all three. Check Service dashboard spare-cost and Used-stock readers filter by reason.
- RLS (1.1): ops FOR ALL write policies `spare_handovers_write_ops` / `spare_handover_items_write_ops` dropped (select policies stay); every write goes through the RPCs. `admin_sign_spare_handover` re-issued SECURITY DEFINER, pending + unsigned only, never changes status. `technician_stock_levels_write_ops` dropped in step D (all writers are definer).
- Product / gift consumption: `create_sale`, service-to-sale, gift redemption take from the warehouse; `create_service_invoice` is spare-only. Step 1.3 lifts the spares-only gate (owner D4): products and gifts leave a technician through returns (and the delivery hand-over later); a handed-over product that is sold from the warehouse instead still needs a return (MEMORY.md 2026-12-22).
- Admin Stock-tab log (`buildStockLog`): lists confirmed hand-overs only (pending / cancelled moved nothing).
- Low-stock trigger `_notify_technician_low_stock` on `technician_stock_levels`: still fires.
- Parallel-session rule: `create_spare_handover` / `create_spare_return` re-issued from their live definitions (md5 pinned at apply).

## Edge cases
- Technician accepts twice (offline replay) → second call no-op, same result.
- Two hand-overs same day → both listed (today's screen crashed on two).
- Pending hand-over never accepted → stays on his "To accept" list + shown as pending to staff; staff can cancel.
- received_qty > given → refused. received_qty 0 → line not moved, flagged.
- Return more than held / item he doesn't hold → refused. Two open requests for the same item → second limited to remaining.
- Technician deactivated with stock → stock tab shows him with balance until returned.
- Damaged photo upload fails offline → request queued with the photo in the outbox, as job photos are.
- Item deactivated after hand-over → still returnable, not offered for new hand-overs.
- Sales admin / customer / anon → refused by RPC role checks and RLS.

## Acceptance criteria
1. Ops staff hand any active item to one technician with their signature; sales admin can't.
2. Nothing moves until the technician accepts; on accept, warehouse −received, technician +received, difference alerted.
3. Confirm can't be pressed before admin has signed; a technician can't supply the admin signature.
4. Pending hand-overs from any date are visible and acceptable; two on one day both work.
5. Job picker shows his stock first; billing a held spare lowers his stock, not the warehouse.
6. Inventory shows Warehouse / With technicians / Total, and Total drops by exactly the qty used.
7. Technician requests a return (Unused/Damaged); stock moves only when staff receive it; damaged handled per D3.
8. Ledger per technician: handed over, used, returned, damaged, balance — matches `technician_stock_levels`.
9. Suggest fills last-30-days use minus balance minus pending hand-over qty (pressing it again before he accepts does not double up).
10. No balance ever goes negative.

## Status
- Plan written 2026-12-21, owner approved D1–D6.
- Step A (1.1) built + committed on feat/tech-stock-handover 2026-12-22: migration 20270310100000 + rollback + SQL test written. Migration NOT applied; SQL test NOT run yet (lead runs migration body + test in one request). Spares-only gate on create pending owner confirmation (see impact map).
- Step B (1.2) built + committed 2026-12-22 after fix round: migration 20270311100000 + rollback + SQL test written, NOT applied / NOT run. App: Settings switch, "My stock" first in the job spare picker (warn OFF / block ON, search + typed spares hidden ON, offline cache), installation qty cap, Inventory Warehouse / With technicians / Total. Installation cap is per sale (`service_tickets.source_invoice_id`). Open: race + sibling-cap lock need a manual two-session check; completed tickets before the migration are not counted against the sale cap (historic gap).
- Step C (1.3) built + committed 2026-12-22 after fix round, migration NOT applied, SQL tests NOT run (82 checks; lead runs A + B + C bodies then tech_stock_returns + tech_stock_handover_accept tests in one request). Open: owner choice on product/gift double-count (MEMORY.md): migration 20270312100000 + rollback + `tests/tech_stock_returns.test.sql`. Gate lifted (any item type); `request_spare_return` (technician, offline outbox op `spare_return.request`, replay key), `receive_spare_return` (office signs, qty per line), `reject_spare_return` (reason), `create_spare_return` re-issued definer (any item type + reason, open-request rule). Damaged = photo or note. App: technician "Return stock" screen + his returns list on My Stock; admin Returns tab with incoming requests (receive / reject) + direct entry + history with status.
  - Fix round: gift/product delete guards see technician stock; photo + signatures `data:image` only; received return dated the IST receive day; open requests always listed (own query); My Stock + returns cached for offline; stuck return shown on My Stock; product/gift hand-over warning (owner question open, see MEMORY).
- Step D (1.4) built + committed 2026-12-22 (branch only): migration 20270313100000 + rollback + `tests/tech_stock_ledger.test.sql` (NOT applied / NOT run). `resolve_handover_dispute` + admin "Close difference"; ledger all item types + Damaged (inside Returned); `my_stock_ledger` + technician "My stock movements"; `technician_stock_levels_write_ops` dropped; 24h hand-over alert reworded, to ops + master. Open: staff ledger `qty_used` still includes warehouse shortfall (MEMORY.md).
  - Fix round: close refused when the hand-over's `spare_handover` movements differ from the received qty (pre-step-A create moved the full qty_given) - UI shows the return hint instead of the button on confirmed lines with no `accepted_at`; 24h alert says "waiting for office signature" for old unsigned pending hand-overs; `my_stock_ledger` max 366 calendar days incl. both ends; stale refusals close the form; button aria-label, note autofocus/scroll/Escape, closed note clamped; My stock movements wrap names, show item type, Retry. Known limits: AC8 in the staff ledger holds only for technicians with no `service_use_shortfall` bills; Inventory header counts (total / low / out) use warehouse rows only (owner decisions pending).
- Step E (1.5) built + committed 2026-12-22 (branch only): migration 20270314100000 + rollback + `tests/tech_stock_suggest.test.sql` (25 checks after the fix round, NOT applied / NOT run). `suggest_handover_qty` (ops staff, active spares, van + shortfall use in the last 30 days minus balance, > 0, biggest first); admin hand-over form "Suggest" fills editable lines, keeps filled ones, empty state when nothing to suggest.

- **LIVE 2026-12-26:** migrations 20270310100000-20270315100000 applied (one transaction each, registered), main c1bd8b9f deployed on Vercel. Own-stock switch OFF, delivery pay 0.
