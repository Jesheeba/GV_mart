-- wa-wire-remaining-stages (build-docs/features/wa-wire-remaining-stages.md), owner approved 2026-12-21.
--
-- A: no "complaint registered" (milestone.booked) for the visits a sale schedules ahead. _schedule_amc_visits,
--    renew_amc_plan, create_sale, register_product_via_qr, create_rental and create_service_invoice insert them with the
--    titles 'AMC scheduled service k of n', 'Warranty scheduled service k of n', 'Rental scheduled service'. A customer
--    complaint can also be type amc/warranty (_detect_ticket_type), so the title is the test, not the type alone.
--    renew_amc_plan does not set visit_no, so visit_no cannot be the test. Assigned / on the way / completed still send.
--    Body otherwise identical to the live one (md5 b4cd676c2a9f0314d6eeb4ef23dd5c3c read 2026-12-21).
-- Mappings for the new wa-scheduled-tasks messages (templates approved 2026-11-12, variable names checked against Wasi).

create or replace function public._milestone_ticket_notify()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_customer record;
  v_milestone text;
begin
  if tg_op = 'INSERT' then
    -- A: a visit scheduled ahead by a sale/renewal is not a complaint; it gets its own confirmation 2 days before
    if new.type in ('amc', 'warranty', 'rental')
       and new.name_of_complaint ~ '^(AMC|Warranty|Rental) scheduled service( [0-9]+ of [0-9]+)?$' then
      return new;
    end if;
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

insert into public.whatsapp_event_templates (org_id, event_key, language, wasi_template_name, param_map)
select o.id, v.event_key, 'en', v.wasi_template_name, v.param_map::jsonb
from public.organizations o
cross join (
  values
    ('visit_confirm.amc',      'gvm_amc_visit_confirmation',      '{"customer_name":"customer_name","visit_number":"visit_number","scheduled_date":"scheduled_date"}'),
    ('visit_confirm.warranty', 'gvm_warranty_visit_confirmation', '{"customer_name":"customer_name","visit_number":"visit_number","scheduled_date":"scheduled_date"}'),
    ('warranty_missed_visit',  'gvm_warranty_service_reminder',   '{"customer_name":"customer_name"}'),
    ('paid_service_due',       'gvm_paid_service_due_reminder',   '{"customer_name":"customer_name","scheduled_date":"scheduled_date"}')
) as v(event_key, wasi_template_name, param_map)
on conflict (org_id, event_key, language) do update
  set wasi_template_name = excluded.wasi_template_name,
      param_map = excluded.param_map;
