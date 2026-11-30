-- Rollback for 20270111100000_rework_integrity_guards.sql: drops the three new guards and restores the core
-- (20270102100100) body of _trg_service_tickets_rework_guard. No data is touched.
drop trigger if exists service_visits_finished_guard on public.service_visits;
drop trigger if exists invoices_rework_guard on public.invoices;
drop trigger if exists service_tickets_rework_delete_guard on public.service_tickets;
drop function if exists public._trg_service_visits_finished_guard();
drop function if exists public._trg_invoices_rework_guard();
drop function if exists public._trg_service_tickets_rework_delete_guard();

create or replace function public._trg_service_tickets_rework_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and (
       new.rework_of_ticket_id is distinct from old.rework_of_ticket_id
    or new.rework_responsible_technician_id is distinct from old.rework_responsible_technician_id
    or new.rework_reason is distinct from old.rework_reason
    or new.rework_raised_by is distinct from old.rework_raised_by
    or new.rework_raised_at is distinct from old.rework_raised_at
    or new.rework_outcome is distinct from old.rework_outcome
    or new.rework_escalation_reason is distinct from old.rework_escalation_reason
    or ((new.type::text = 'rework') is distinct from (old.type::text = 'rework'))
  ) then
    raise exception 'service_tickets: rework fields can only be changed through the rework actions';
  end if;
  return new;
end $$;
revoke all on function public._trg_service_tickets_rework_guard() from public, anon, authenticated;
