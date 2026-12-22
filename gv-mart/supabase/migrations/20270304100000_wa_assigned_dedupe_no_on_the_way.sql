-- Owner decisions 2026-12-22 (live test on ticket #8):
--  1. "Stop repeats": a job that is unassigned and then given back to the SAME technician sent
--     "technician assigned" twice. _milestone_ticket_notify now records the technician on the 'assigned'
--     row and skips if that ticket already has an 'assigned' row for the same technician. A different
--     technician still gets a new message (the customer needs the new name and phone).
--     Every assign path (assign_ticket_technician, _auto_assign_ticket_internal,
--     _auto_assign_next_ticket_to_technician, create_sale) sets appointments.technician_id BEFORE the
--     ticket status UPDATE, so the trigger can read it. No technician found -> sends as before.
--  2. "Technician on the way: no need to send". It fired on service_visits INSERT, i.e. at arrival, not
--     departure. The trigger is dropped; the function stays (unused) so the rollback is one statement.
-- Body otherwise identical to live (md5 b4cd676c2a9f0314d6eeb4ef23dd5c3c, read 2026-12-22). The INSERT
-- trigger's WHEN clause (20270303100000) is not touched.

create or replace function public._milestone_ticket_notify()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_customer record;
  v_milestone text;
  v_tech uuid;
begin
  if tg_op = 'INSERT' then
    v_milestone := 'booked';
  elsif tg_op = 'UPDATE' and new.status = 'assigned' and old.status is distinct from 'assigned' then
    v_milestone := 'assigned';
  elsif tg_op = 'UPDATE' and new.status = 'completed' and old.status is distinct from 'completed' then
    v_milestone := case when new.type = 'installation' then 'installation_completed' else 'completed' end;
  else
    return new;
  end if;

  if v_milestone = 'assigned' then
    select a.technician_id into v_tech
      from public.appointments a
     where a.ticket_id = new.id and a.technician_id is not null
     order by a.updated_at desc nulls last
     limit 1;
    if v_tech is not null and exists (
      select 1 from public.whatsapp_outbox w
       where w.ref_type = 'service_ticket' and w.ref_id = new.id and w.milestone = 'assigned'
         and w.payload ->> 'technician_id' = v_tech::text
    ) then
      return new;
    end if;
  end if;

  select id, mobile into v_customer from public.customers where id = new.customer_id;
  if v_customer.id is not null then
    insert into public.whatsapp_outbox (org_id, direction, to_mobile, customer_id, milestone, template, payload, ref_type, ref_id, status)
    values (new.org_id, 'outbound', v_customer.mobile, v_customer.id, v_milestone, 'milestone.' || v_milestone,
            jsonb_build_object('ticket_id', new.id, 'type', new.type)
              || case when v_tech is not null then jsonb_build_object('technician_id', v_tech) else '{}'::jsonb end,
            'service_ticket', new.id, 'sent');
  end if;

  return new;
end;
$function$;

revoke all on function public._milestone_ticket_notify() from public, anon, authenticated;

drop trigger if exists service_visits_milestone_notify on public.service_visits;
