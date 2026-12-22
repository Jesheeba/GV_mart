-- wa-wire-remaining-stages (build-docs/features/wa-wire-remaining-stages.md), owner approved 2026-12-21.
--
-- A: no "complaint registered" (milestone.booked) for the visits a sale schedules ahead. create_sale,
--    register_product_via_qr, create_rental and create_service_invoice insert warranty / rental visits with the titles
--    'Warranty scheduled service k of n' / 'Rental scheduled service' and no contract_id, so the insert trigger's
--    WHEN (contract_id IS NULL) let each one through (AMC visits carry contract_id and were already excluded).
--    A customer complaint can also be type warranty (_detect_ticket_type), so the title is the test, not the type alone.
--    Only the trigger's WHEN clause changes; _milestone_ticket_notify is untouched. Assigned / on the way / completed
--    still send (separate UPDATE trigger). Live definition read 2026-12-21:
--    AFTER INSERT ... FOR EACH ROW WHEN ((new.contract_id IS NULL)) EXECUTE FUNCTION _milestone_ticket_notify()
-- Mappings for the new wa-scheduled-tasks messages (templates approved 2026-11-12, variable names checked against Wasi).

drop trigger if exists service_tickets_milestone_notify on public.service_tickets;
create trigger service_tickets_milestone_notify
  after insert on public.service_tickets
  for each row
  when (new.contract_id is null
        and not (new.type in ('amc', 'warranty', 'rental')
                 and new.name_of_complaint ~ '^(AMC|Warranty|Rental) scheduled service( [0-9]+ of [0-9]+)?$'))
  execute function public._milestone_ticket_notify();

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
