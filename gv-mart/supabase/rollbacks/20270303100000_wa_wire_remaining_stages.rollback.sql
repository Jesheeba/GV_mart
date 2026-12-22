-- Rollback of 20270303100000_wa_wire_remaining_stages: the insert trigger's WHEN clause as read live 2026-12-21, and the
-- 4 new mapping rows removed. _milestone_ticket_notify was not changed by the migration.

drop trigger if exists service_tickets_milestone_notify on public.service_tickets;
create trigger service_tickets_milestone_notify
  after insert on public.service_tickets
  for each row
  when (new.contract_id is null)
  execute function public._milestone_ticket_notify();

delete from public.whatsapp_event_templates
 where event_key in ('visit_confirm.amc', 'visit_confirm.warranty', 'warranty_missed_visit', 'paid_service_due');
