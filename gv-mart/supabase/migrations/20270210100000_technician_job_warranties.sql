-- serial numbers S5 (2026-12-08): the technician on a delivery/installation job reads that bill's warranties so they
-- can fill empty serials (technicians have no SELECT on warranties). Read-only. Same "on the job" rule as
-- set_warranty_serial: an open (scheduled / in_progress) appointment of this technician on this ticket.
-- Anyone else (other technician, finished job, other org, office) gets no rows. Voided warranties are left out.
begin;

create or replace function public.technician_job_warranties(p_ticket_id uuid)
returns table (id uuid, product_name text, serial_no text)
language sql
stable
security definer
set search_path = public
as $$
  select w.id, coalesce(p.name, '—'), w.serial_no
    from public.service_tickets t
    join public.warranties w on w.invoice_id = t.invoice_id and w.org_id = t.org_id and w.voided_at is null
    left join public.products p on p.id = w.product_id
   where t.id = p_ticket_id
     and t.org_id = public.current_org_id()
     and t.type in ('installation', 'delivery')
     and exists (select 1 from public.appointments a
                  where a.ticket_id = t.id and a.technician_id = public.current_technician_id()
                    and a.status in ('scheduled', 'in_progress'))
   order by p.name, w.created_at, w.id;
$$;
revoke all on function public.technician_job_warranties(uuid) from public, anon;
grant execute on function public.technician_job_warranties(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
