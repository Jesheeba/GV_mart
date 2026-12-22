-- Rollback for 20270304100000: restores the live body read 2026-12-22 (md5 b4cd676c2a9f0314d6eeb4ef23dd5c3c)
-- and the "on the way" trigger.
CREATE OR REPLACE FUNCTION public._milestone_ticket_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_customer record;
  v_milestone text;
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

  select id, mobile into v_customer from public.customers where id = new.customer_id;
  if v_customer.id is not null then
    insert into public.whatsapp_outbox (org_id, direction, to_mobile, customer_id, milestone, template, payload, ref_type, ref_id, status)
    values (new.org_id, 'outbound', v_customer.mobile, v_customer.id, v_milestone, 'milestone.' || v_milestone,
            jsonb_build_object('ticket_id', new.id, 'type', new.type), 'service_ticket', new.id, 'sent');
  end if;

  return new;
end;
$function$
;
revoke all on function public._milestone_ticket_notify() from public, anon, authenticated;

drop trigger if exists service_visits_milestone_notify on public.service_visits;
create trigger service_visits_milestone_notify after insert on public.service_visits
  for each row execute function public._milestone_visit_notify();
