# PLAN — Share invoice on WhatsApp (2026-12-19, awaiting owner approval)

Branch `feat/invoice-share` (from main d0a0c25), worktree `_local_only/worktrees/invoice-share`. Previous plans are in git history.

## 1. Goal and scope
- After a bill, the technician (on site) or office staff (Sales invoice page, Service ticket page) can send the invoice PDF to a number the customer gives, **only after ticking that the customer agreed**.
- Two ways to send: **GV Mart WhatsApp** (business number, approved template `gvm_invoice_document` with the PDF attached) and **From my phone** (opens the phone's WhatsApp with the message + invoice link; works today, no approval).
- Service ticket page gets a link to its invoice (missing today) and the Share button.
- **Out of scope:** changing the automatic text bill message (kept as is), changing the customer's saved mobile, e-mail, printing changes, bulk sending.

## 2. Project memory respected
- WhatsApp sends use the existing `wa-send-core` direct-template path (`headerMediaUrl` = PDF), as `po_quote_request_doc_v3` does; no new provider code.
- PDF built server-side with `pdf-lib` like `generate-quote-pdf` (the invoice page's Print is browser-only and can't be attached).
- Template `gvm_invoice_document` submitted 2026-12-19 via Wasi API, **pending Meta review**; the business-number button stays hidden until it is approved and its PDF header is confirmed.
- Technicians have no direct read on `invoices` → all invoice reads/sends go through a server function that checks the caller.
- DB changes only on the owner's words; worktree-only; merge to main on the owner's words.

## 3. Features (build order)
1. **[invoice-share](features/invoice-share.md)**: invoice PDF + share dialog + send function + Service page link. One feature, three commits (PDF, send, screens).

## 4. Open questions (recommended answer first)
1. Who can share: the technician only for his own job's bill, plus office roles (master, operation admin, sales admin)? **Recommended: yes.**
2. Save the typed number to the customer? **Recommended: no** — only logged with the share (who, when, which number, consent).
3. The "From my phone" message carries a link to the PDF. Anyone holding that link can open the bill, so the link uses a long random address, not the invoice number. **OK?**
