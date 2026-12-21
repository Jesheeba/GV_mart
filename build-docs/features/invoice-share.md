# Share invoice on WhatsApp (2026-12-19, revised to owner's decisions)

## Purpose
Customers ask for their bill on WhatsApp, often on another number. Until now they got only an automatic text (and, in practice, nothing: business sends are held, see MEMORY). There was no PDF and no share option, and the Service page didn't link to the bill.

## Owner decisions
- Technician: only the bill of **his own job**, right when he creates it (bill step). Office (master / operation_admin): from the Service ticket page.
- The customer's mobile is filled in; retyped only if they want another number. The typed number is logged, not saved to the customer.
- **No link: the PDF itself is attached** in both ways.

## Architecture
### DB: `20270219100000_invoice_share.sql` (not applied; needs the owner's apply words)
- `invoices.pdf_path`, `invoices.pdf_generated_at`.
- **Private** bucket `invoice-pdfs` (PDF only, 2 MB). Meta gets a 1-hour signed URL; nobody gets a lasting link.
- `invoice_shares` log: invoice, to_mobile (10-digit check), channel `phone`|`business`, consent_confirmed (must be true), shared_by, outbox_id. RLS: ops staff read; writes only by the function.

### Edge Function `invoice-share` (POST {invoiceId, action, channel, mobile, consent})
- `status`: whether the business way is ready + the customer's mobile.
- `share`: checks access (`_shared/invoice-share-rules.ts`), consent, number, rate limit (5 per invoice per 10 min), not cancelled. Builds the PDF (`_shared/invoice-pdf.ts`, pdf-lib; maths in `invoice-pdf-model.ts`, same as InvoicePage), stores it, logs the share.
  - `phone` → returns the PDF bytes.
  - `business` → `sendMessage` with template `gvm_invoice_document` + PDF as the document header; reports sent / not sent (test mode, provider error) from the outbox row.
- Access: master/operation_admin any bill; technician only a `spare` (service) bill on a ticket with his appointment, ≤ 24 h old.
- Business way is enabled only when the synced template cache has `gvm_invoice_document` approved **with a DOCUMENT header**, synced ≤ 3 days ago.

### App
- `ShareInvoiceButton` (shared dialog): mobile prefilled + editable, consent tick, **Share PDF from my phone** (Web Share API with the file → WhatsApp; download where files can't be shared), **Send from GV Mart WhatsApp** (disabled with a note until the template can carry the PDF).
- Technician bill step (`TechInvoiceShare`): after "Create invoice", waits for the bill to sync (ticket completed with its invoice), then shows Share.
- Service ticket page: **Share invoice** (master, operation_admin) and **View invoice** (master only; the invoice page is sales-role only).

## Impact map
- `invoices`: two nullable columns; no reader changes. `create_service_invoice` / `create_sale` untouched.
- WhatsApp: business shares add `whatsapp_outbox` rows (`ref_type invoice`, template `invoice.share`); test mode and dispatcher rules apply as for every send. The signed URL (1 h) sits in that row's payload.
- OnSiteVisitPage invoice step, TicketDetailPage header, en/ta i18n (`invoiceShare.*`).

## Edge cases
- Bill still queued on the phone → "Share will appear once the bill reaches the office…" (polls every 5 s). A bill the server rejects (e.g. zero stock) never shows Share.
- Installation ticket whose invoice_id is still the sale bill → technician waits for completion; server refuses non-`spare` bills to technicians.
- Wrong number / no consent → blocked in the dialog and by the server.
- Template without a document header, test mode, Wasi/Meta failure → clear message; phone share still works.
- Cancelled invoice → refused. Tamil text: the standard PDF font can't draw it, so Tamil letters are left out of the PDF (names fall back to their English part or "Customer").
- Share sheet closed → nothing logged as an error; the share row is still written (the PDF was produced for that number).

## Acceptance criteria
1. Technician creates a bill → Share appears once synced → number prefilled → retype → tick → PDF opens in the phone's share sheet.
2. No consent tick or a bad number → nothing is sent (UI and server).
3. A technician can't share another technician's bill, a sale bill, or a bill older than 24 h (403).
4. Service ticket page shows Share (master/operation_admin) and View invoice (master) for a billed ticket.
5. PDF totals match the invoice page (GST, no-GST, discount, exchange, part-paid).
6. Business send works only with an approved template that has a document header; otherwise disabled with a note.
