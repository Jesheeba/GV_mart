# Add serial later — office (S4) + technician at delivery/installation (S5) — 2026-12-07

## Purpose
A serial skipped at billing (box not at hand, item delivered later) can be added afterwards without touching the locked invoice.

## Architecture
- RPC `set_warranty_serial` (defined in `serial-at-sale.md`).
- **S4 office:**
  - Warranty list: search also matches serial. Each row without a serial has "Add serial" (type or scan) and office roles have "Edit serial".
  - Invoice page and print: under each product line, "SN: A1, A3" from that invoice's non-voided warranties for the product. Blank units are not printed.
- Who: master, sales person (sales_admin), and the technician on the job (owner 2026-12-07). Not operation_admin.
- **S5 technician:**
  - On a delivery/installation job whose ticket has an `invoice_id`, a "Serial numbers" card lists that invoice's warranties with no serial, with a box + scan button each.
  - It saves through the technician outbox (offline-safe, same as other technician writes) → `set_warranty_serial`.
  - Technicians can fill empty serials only, never change them.

## Impact map
| Touches | Risk |
|---|---|
| `AmcWarrantyListPage` | Search + row action. Filter performance is client-side, as today. |
| `InvoicePage` (print) | Extra line per product. Check print layout on A4/thermal. |
| Technician `JobDetailPage` / `OnSiteVisitPage`, outbox | New queued action type. Must replay idempotently (same serial twice = no-op). |
| `audit_log` | One row per change. |
| Invoice write lock | Untouched: serial lives on the warranty. |

## Edge cases
- Outbox replay after another person already set a serial → refused for the technician (non-empty). The card shows the current value; the action is not retried forever.
- Warranty voided (sale cancelled) → refused, row hidden.
- Duplicate serial → refused with the serial named.
- Technician not assigned to that ticket → refused.

## Acceptance criteria
1. Office adds/edits a serial on the Warranty list → saved, audit row, visible on the invoice page.
2. Search by serial finds the warranty.
3. Invoice print lists serials per product; blank units are omitted.
4. Technician on an assigned installation job fills an empty serial (online and offline-then-sync) → saved.
5. Technician change of an existing serial, unassigned technician, or voided warranty → refused.

## As built — S4 office (2026-12-08)
- Warranty list: search matches serial; master / sales person see "Add serial" (no serial) or the serial with a pencil (edit) → `WarrantySerialDialog` (type or scan, Save, Remove serial). Voided rows read-only.
- Invoice page + print: "SN: A1, A3" under each product line (non-voided, non-blank). The "Generated with this sale" card shows each warranty's serial with Add/Edit for office roles.
- Known limit: the same product on two lines of one bill shows all its serials on both lines (warranties carry product, not line).
- Helpers `src/lib/warrantySerial.ts`; `setWarrantySerial` (services/amc.ts) + `useSetWarrantySerial` (invalidates warranties + invoice extras). `database.ts` hand-patched for `set_warranty_serial` and S5's `technician_job_warranties`.
- Found, NOT changed (needs owner call): RLS policy `warranties_write_ops_sales` lets operation_admin (and sales) update `warranties.serial_no` directly via the REST API, skipping `set_warranty_serial`'s role rule, duplicate message and audit row. The unique index still blocks duplicates.
- Owner 2026-12-08 "yes close it": migration `20270211100000_warranty_serial_via_rpc_only` = trigger refusing any direct client (authenticated/anon) set/change/clear of `serial_no`; definer RPCs (set_warranty_serial, create_sale, register_product_via_qr) unaffected; other columns still editable. Rehearsal on live 9/9, rolled back, no residue. **NOT applied**: the live apply was blocked by the session permission check, waits for owner to re-confirm.

## As built — S5 technician (2026-12-08)
- New read-only RPC `technician_job_warranties(p_ticket_id)` (migration `20270210100000`): technicians have no SELECT on warranties, so the job technician gets that bill's non-voided warranties (id, product name, serial) only while their appointment on this installation/delivery ticket is scheduled / in progress. Anyone else gets no rows. Rehearsal 7/7, rolled back, no residue. **APPLIED LIVE 2026-12-08** (owner "go apply"; renumbered from 20270209100000, which used-stock owns). Post-apply 7/7 on live, no residue.
- `JobSerialsCard` on the technician Invoice step of installation/delivery jobs: units already serialled show ✓; empty ones get box + Scan + Save. Save is queued (`warranty.set_serial` outbox kind → `set_warranty_serial`), so it works offline; it shows "saved, syncing" until the list refreshes.
- Offline limit: duplicates can't be checked until sync; a refused replay stops at the outbox retry cap and the serial stays empty for the office to fix.
