-- Rollback of 20270301100000_wa_wire_remaining_stages: the live _milestone_ticket_notify body read 2026-12-21
-- (md5 b4cd676c2a9f0314d6eeb4ef23dd5c3c, verbatim) and the 4 new mapping rows removed.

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
$function$;

revoke all on function public._milestone_ticket_notify() from public, anon, authenticated;

delete from public.whatsapp_event_templates
 where event_key in ('visit_confirm.amc', 'visit_confirm.warranty', 'warranty_missed_visit', 'paid_service_due');
