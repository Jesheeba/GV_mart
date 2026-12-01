-- Audit 2026-12-01, item 7 (build-docs/features/audit-invoice-write-lock.md).
-- Sales staff could INSERT/UPDATE/DELETE invoices and invoice_items directly over REST (policies *_write_sales, FOR ALL),
-- bypassing create_sale's discount caps, GST rules and approvals, e.g. PATCH total/amount_paid or delete an invoice.
-- Every legitimate writer is a SECURITY DEFINER function (verified live 2026-12-01: no invoker function or trigger writes
-- these tables) and the app never writes them directly (grep of src + edge functions), so clients become read-only.
-- SELECT policies are unchanged.

drop policy if exists invoices_write_sales on public.invoices;
drop policy if exists invoice_items_write_sales on public.invoice_items;

revoke insert, update, delete on public.invoices from authenticated, anon;
revoke insert, update, delete on public.invoice_items from authenticated, anon;
