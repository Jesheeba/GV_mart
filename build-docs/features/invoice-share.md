# Share invoice on WhatsApp (2026-12-19)

## Purpose
Customers ask for their bill on WhatsApp, often on a different number. Today they only get an automatic text with the total on the saved mobile; there is no PDF and no way to send it elsewhere, and the Service page has no share option or even a link to the bill.

## Architecture
### DB (one migration, waits for owner's apply words)
- `invoices.pdf_path text` (random object path), `invoices.pdf_generated_at timestamptz`.
- Public storage bucket `invoice-pdfs`; object name `<org>/<random uuid>.pdf` (not guessable from the invoice id). Meta must fetch it without auth.
- `invoice_shares` log: invoice_id, to_mobile, channel (`business`|`phone`), consent_confirmed (must be true), shared_by, created_at, outbox_id. RLS: ops staff read; inserts only by the function.

### Edge Functions
- `invoice-pdf` (POST {invoiceId}): caller must be ops staff, or the technician whose visit produced the bill. Builds the PDF (letterhead from organization profile, customer, lines, discount, GST/no-GST, total, paid/balance, payment mode) with `pdf-lib`, uploads, saves `pdf_path`; returns the public URL. Rebuilds only if the invoice changed after `pdf_generated_at`.
- `invoice-share` (POST {invoiceId, mobile, consent, channel}): same caller check; mobile = 10-digit Indian number (normalised to 91XXXXXXXXXX); consent must be true; per-user rate limit (10 shares / 10 min). `business`: ensures the PDF, then sends `gvm_invoice_document` (customer_name, invoice_number, invoice_date, amount + PDF header) through `wa-send-core` → `whatsapp_outbox` row (`ref_type = invoice`, `sent_by`). `phone`: ensures the PDF and returns the prepared text + link. Both write `invoice_shares`.

### App
- `ShareInvoiceDialog` (shared): number box prefilled with the customer's mobile, editable; required tick "Customer agreed to receive the invoice on this number"; buttons **Send from GV Mart WhatsApp** (hidden until the template is approved) and **Share from my phone** (opens `https://wa.me/91XXXXXXXXXX?text=…`). Shows the result (sent / failed with reason).
- Placed on: technician bill confirmation (after the bill is saved) + technician History detail; Sales → invoice page; Service ticket page (with a new "View invoice" link).

## Impact map
- `invoices`: two new nullable columns — no existing reader breaks. `create_service_invoice` / `create_sale` unchanged.
- WhatsApp: new outbox rows of `ref_type = invoice` via the existing dispatcher; the automatic text bill message is unchanged.
- Storage: new public bucket (bills become public to anyone holding the random link).
- Technician app: the dialog needs a live connection (no offline queue) — shows "You're offline" instead.
- i18n: new keys en + ta.

## Edge cases and failure modes
- Bill not yet saved (still in the phone's queue) → Share disabled with "Bill not saved yet".
- Cancelled invoice → share refused; credit-note shares out of scope.
- Wrong/short number → blocked before sending. Consent not ticked → buttons disabled; server rejects too.
- Template not approved / Wasi down / Meta rejects → outbox row failed, dialog shows the reason, "From my phone" still works.
- PDF build fails → nothing sent, clear error. Same invoice shared twice → allowed, each logged.
- Customer outside 24 h window → fine, a template is used.
- Security: function re-checks role and job ownership; a technician can't share another technician's or a sale bill; rate limit stops misuse.

## Acceptance criteria
1. Technician bills a job → Share opens → number prefilled → edit to another number → tick consent → "From my phone" opens WhatsApp with the message and a working PDF link.
2. Once the template is approved: "Send from GV Mart WhatsApp" delivers the PDF to the typed number; the outbox row and `invoice_shares` row exist with the sender and number.
3. Without the tick, nothing can be sent (UI and server).
4. Service ticket page shows "View invoice" and Share for a billed job; Sales invoice page has Share.
5. A technician cannot share a bill that isn't from his own job (server returns 403).
6. PDF totals match the invoice page exactly (GST, no-GST, discount, part-paid cases).
