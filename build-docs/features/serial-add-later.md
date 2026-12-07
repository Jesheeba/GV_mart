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
