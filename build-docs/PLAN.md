# PLAN — Share invoice on WhatsApp (2026-12-19, approved with owner changes)

Branch `feat/invoice-share` (from main d0a0c25), worktree `_local_only/worktrees/invoice-share`. Previous plans are in git history.

## 1. Goal and scope
- Technician: only on **his own job, at the bill step** (not History), to the customer only. Office: Service ticket page.
- Number box pre-filled with the customer's mobile; retyped only if the customer gives another. Consent tick required.
- Customer always gets the **PDF attached — never a link**. Two ways: **GV Mart WhatsApp** (template `gvm_invoice_document`, PDF header) and **From my phone** (the phone's share sheet hands the PDF file to WhatsApp).
- Service ticket page gets a "View invoice" link (missing today) and the Share button.
- **Out of scope:** changing the automatic text bill message (kept as is), changing the customer's saved mobile, e-mail, printing changes, bulk sending.

## 2. Project memory respected
- WhatsApp sends use the existing `wa-send-core` direct-template path (`headerMediaUrl` = PDF), as `po_quote_request_doc_v3` does; no new provider code.
- PDF built server-side with `pdf-lib` like `generate-quote-pdf` (the invoice page's Print is browser-only and can't be attached).
- Template `gvm_invoice_document` submitted 2026-12-19 via Wasi API, **pending Meta review**; the business-number button stays hidden until it is approved and its PDF header is confirmed.
- Technicians have no direct read on `invoices` → all invoice reads/sends go through a server function that checks the caller.
- DB changes only on the owner's words; worktree-only; merge to main on the owner's words.

## 3. Features (build order)
1. **[invoice-share](features/invoice-share.md)**: invoice PDF + share dialog + send function + Service page link. One feature, three commits (PDF, send, screens).

## 4. Owner decisions (2026-12-19)
1. Technician: own job, at bill creation only; to the customer. Office: Service page.
2. Mobile auto-filled, retype only if different; typed number is logged, not saved to the customer.
3. No link: PDF attached in both ways. → PDFs kept in a **private** bucket; Meta gets a short-lived signed URL.
