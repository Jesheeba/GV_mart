# Invoice numbers (2026-12-19, approved; built 2026-12-21, not applied)

## Purpose
Bills show `#3F9A1C7E` (uuid prefix). GST (CGST Rule 46(b)) needs a consecutive serial number, ≤16 characters, unique for the financial year. Today's codes are random, so they don't meet it.

## Owner decisions
- Restart every 1 April, shown `2026-27/1`.
- Number all existing invoices in date order; the old code stays searchable.

## Architecture
### DB: `20270222100100_invoice_numbers.sql` (not applied; needs the owner's words)
- Reuses `doc_counters` / `_next_doc_no` from [ticket-numbers](ticket-numbers.md), `kind = 'invoice'`, `period` = financial year.
- `_fy_label(ts) returns text`: date in Asia/Kolkata; April–March → `2026-27`. Stable (time-zone conversion), internal only.
- `invoices.invoice_fy text`, `invoices.invoice_seq int`, `invoices.invoice_no text generated always as (invoice_fy || '/' || invoice_seq) stored`. `unique (org_id, invoice_fy, invoice_seq)`.
- BEFORE INSERT trigger: `invoice_fy` = `_fy_label(created_at)`, or `'TEST'` when the customer is a test customer. `invoice_seq` = `_next_doc_no(...)`. Values sent in are ignored. BEFORE UPDATE trigger refuses changes to `invoice_fy`/`invoice_seq`.
- Backfill: per org and year in `created_at, id` order. Test customers' bills go to `TEST`. Counters seeded. Then `not null`.

### App
- `invoiceRef(inv)` helper → `inv.invoice_no` (old code only if missing).
- Add `invoice_no` to selects behind: InvoicePage (print + WhatsApp text), Sales list, customer detail, cancellation form/tab/panel print, ticket detail "created from invoice", header search.
- Search: `2026-27/12` exact; plain `12` → that number in any year; old 8-char code still matches.

- Built as: `useInvoiceRefs(ids)` for bills known only by id (cancellation cards, ticket "created from invoice"); customer booking detail shows the number next to "Invoice"; i18n invoice strings drop the `#` (`Invoice 2026-27/5`).
- Technician share dialog: technicians can't read `invoices`, so the number comes from the `invoice-share` status reply (`invoiceNo`).

### PDF + WhatsApp
- PDF/file names: `/` replaced (`GV-MART-Invoice-2026-27-5.pdf`) in the client and the edge function.
- `invoice-share-rules.ts` `invoiceNumber()` and `invoice-share/index.ts` → `invoice.invoice_no` on the PDF ("Invoice No: 2026-27/12").
- `wa-event-context.ts` `invoice_no`/`invoice_number` → `invoice_no`.

## Impact map
- `invoices`: 3 columns + 2 triggers. All creators (`create_sale`, `sell_amc_plan(_onsite)`, `renew_amc_plan`, rental billing, rework, technician bill replay, service-to-sale, exchange) get numbers without being re-issued.
- Write lock (audit item 7) unchanged: app roles still can't write invoices.
- Sale cancellation: the cancelled bill keeps its number (row is not deleted).
- Offline technician bills: number given when the queued bill reaches the server. The technician sees it after sync.
- `purge_test_organisation`: org delete cascades counters.
- Reports/CSV exports that show the bill id: switch to `invoice_no`.

## Edge cases
- WhatsApp `invoice_no` vars (wa-event-context) go live only with the held WhatsApp catch-up deploy; until then those messages keep the old code. `invoice-share` must be redeployed after apply (PDF + status number).
- Out of scope, unchanged: UPI payment note (`Invoice <uuid>`), credit notes (own continuous `CN-0001` series), SQL task/alert texts (phase 3).
- A whole-row copy into `invoices` would fail on the generated `invoice_no`: none found in migrations/functions (2026-12-21).
- Bill at 23:59 31 Mar IST → `2025-26`, at 00:00 1 Apr IST → `2026-27/1` (IST, not UTC).
- Parallel bills → serialized on the counter row; rollback → no gap.
- Test customer later unflagged: their old bills stay `TEST/n`. New bills go to the real series.
- A hard delete of a real invoice leaves a gap → rule: cancel, never delete (MEMORY).
- No-GST bill (bill of supply) shares the same series (allowed: "one or multiple series").

## Acceptance criteria
- AC1 New bill from each creator gets `<FY>/<next>`; first bill after 1 April IST is `/1` of the new year.
- AC2 Existing bills numbered 1…N per org per year in creation order; test bills in `TEST`; no duplicates; not null.
- AC3 Parallel bills never duplicate; rolled-back bill leaves no gap.
- AC4 Number can't be set or changed; app roles still can't write `invoices`.
- AC5 Screens, print, PDF and WhatsApp show `2026-27/n`; search by full number, plain `n` and old code works.
- AC6 Length ≤ 16 characters.
