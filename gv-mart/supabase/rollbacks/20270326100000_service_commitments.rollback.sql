-- Rollback for 20270326100000_service_commitments.sql (build-docs/features/amc-service-ledger.md).
-- The service history (promised dates, move log) is LOST: export both tables first. Job cards are not touched; second warranty
-- jobs that were cancelled as 'Done together with the AMC service' stay cancelled.
drop trigger yy_service_commitment_insert on public.appointments;
drop trigger yy_service_commitment_move on public.appointments;
drop trigger yy_service_commitment_status on public.service_tickets;
drop trigger yy_service_commitment_cancel on public.amc_contracts;
drop trigger yy_service_commitment_void on public.warranties;
drop trigger zz_service_commitment_sold on public.amc_contracts;
drop trigger zz_service_commitment_sold on public.warranties;
drop trigger ab_guard_visit_date on public.appointments;
drop table public.service_commitment_delays;
drop function public._service_commitment_for_action(uuid);
drop table public.service_commitments;
drop function public._trg_service_commitment_immutable();
drop function public._trg_service_commitment_delay_append_only();
drop function public._service_ledger_error(uuid, text, uuid, text);
drop function public._service_commitment_apply_status(public.service_tickets);
drop function public._service_commitment_sync(uuid, timestamptz);
drop function public._service_commitment_fill(uuid, uuid);
drop function public._service_commitment_pair(uuid);
drop function public._trg_service_commitment_appointment();
drop function public._trg_service_commitment_ticket();
drop function public._trg_service_commitment_contract_cancelled();
drop function public._trg_service_commitment_warranty_voided();
drop function public._trg_service_commitment_sold();
drop function public._trg_service_commitment_log_move();
drop function public._trg_guard_visit_date();
drop function public.reschedule_service_visit(uuid, date, text);
drop function public.create_service_visit_job(uuid);

-- as in 20260724090000_ticket_cancel_delete.sql
create or replace function public.delete_service_ticket(p_ticket_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ticket service_tickets;
  v_charged_visit_id uuid;
begin
  if not public.is_ops_staff() then
    raise exception 'delete_service_ticket: only master or operation_admin may delete a ticket';
  end if;

  select * into v_ticket from public.service_tickets where id = p_ticket_id;
  if v_ticket.id is null then
    raise exception 'delete_service_ticket: ticket % not found', p_ticket_id;
  end if;
  if v_ticket.org_id is distinct from public.current_org_id() then
    raise exception 'delete_service_ticket: org mismatch';
  end if;

  if v_ticket.invoice_id is not null then
    raise exception 'delete_service_ticket: ticket has invoice % attached and cannot be hard-deleted — cancel it instead', v_ticket.invoice_id;
  end if;

  select id into v_charged_visit_id
  from public.service_visits
  where ticket_id = p_ticket_id and service_charge > 0
  limit 1;
  if v_charged_visit_id is not null then
    raise exception 'delete_service_ticket: ticket has a service visit with a recorded charge and cannot be hard-deleted — cancel it instead';
  end if;

  -- appointments / service_visits (and their sop_steps / spares_used /
  -- ro_checklists / ratings children) all reference service_tickets with
  -- `on delete cascade` (20260701090600_service.sql) — a plain delete here
  -- is enough.
  delete from public.service_tickets where id = p_ticket_id;
end;
$$;
