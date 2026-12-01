-- ROLLBACK for 20270125140000: restores direct sales-staff writes on invoices/invoice_items (the audit gap returns).
grant insert, update, delete on public.invoices to authenticated;
grant insert, update, delete on public.invoice_items to authenticated;
create policy invoices_write_sales on public.invoices
  for all using ((org_id = current_org_id()) and is_sales_staff()) with check ((org_id = current_org_id()) and is_sales_staff());
create policy invoice_items_write_sales on public.invoice_items
  for all using ((org_id = current_org_id()) and is_sales_staff()) with check ((org_id = current_org_id()) and is_sales_staff());
