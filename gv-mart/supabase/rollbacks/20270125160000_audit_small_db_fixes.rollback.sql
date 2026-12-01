-- ROLLBACK for 20270125160000 (part 1 only; the mojibake text fix is not worth undoing).
drop policy if exists leads_insert_own_technician on public.leads;
create policy leads_insert_own_technician on public.leads
  for insert with check (owner_id = (select current_technician_id()) and status = 'new'::lead_status);
