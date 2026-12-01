-- Rework integrity guards (build-docs/features/rework.md; owner 2026-11-30 "fix both gaps too").
-- Closes the two gaps from the 20270102100200 security review. Every guard below fires only for direct API
-- writes (current_user 'authenticated' / 'anon'); SECURITY DEFINER functions run as their owner and pass, so
-- every existing RPC flow (completion, payments, cancel/delete RPCs, admin override) is unchanged.
--
-- Gap F2: operation_admin / sales_admin could drop a completed rework out of the salary count without the
--   master (edit the ticket's status / invoice / customer, delete it, or move/delete its invoice).
-- Gap F4: a technician could edit or delete their own FINISHED visit (times, technician) before the job was
--   marked rework, moving "responsible" onto a colleague (mark_ticket_rework picks the last finished visit).
--   A finished visit = timer_end set. End times are written only by the completion RPCs, never by the app.

-- ── F2a: completed rework ticket fields (extends the core guard; body = 20270102100100 + one block) ──────────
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
  -- F2: a completed rework counts toward the salary penalty; its status, invoice and customer are frozen.
  if current_user in ('authenticated', 'anon') and old.type::text = 'rework' and old.status = 'completed' and (
       new.status is distinct from old.status
    or new.invoice_id is distinct from old.invoice_id
    or new.customer_id is distinct from old.customer_id
  ) then
    raise exception 'service_tickets: a completed rework cannot change status, invoice or customer';
  end if;
  return new;
end $$;

-- ── F2b: a completed rework ticket cannot be deleted directly ──────────────────────────────────────────────
create or replace function public._trg_service_tickets_rework_delete_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and old.type::text = 'rework' and old.status = 'completed' then
    raise exception 'service_tickets: a completed rework cannot be deleted';
  end if;
  return old;
end $$;

drop trigger if exists service_tickets_rework_delete_guard on public.service_tickets;
create trigger service_tickets_rework_delete_guard before delete on public.service_tickets
  for each row execute function public._trg_service_tickets_rework_delete_guard();

-- ── F2c: the invoice of a completed rework: its date (which month it counts in) is frozen, no direct delete ─
-- (deleting it would null service_tickets.invoice_id through the FK and drop the rework from the count).
create or replace function public._trg_invoices_rework_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon')
     and (tg_op = 'DELETE' or new.created_at is distinct from old.created_at)
     and exists (select 1 from public.service_tickets st
                 where st.invoice_id = old.id and st.type::text = 'rework' and st.status = 'completed') then
    raise exception 'invoices: the invoice of a completed rework cannot be % here', case when tg_op = 'DELETE' then 'deleted' else 're-dated' end;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

drop trigger if exists invoices_rework_guard on public.invoices;
create trigger invoices_rework_guard before update of created_at or delete on public.invoices
  for each row execute function public._trg_invoices_rework_guard();

-- ── F4: finished visits are frozen for direct API writes ─────────────────────────────────────────────────
-- Allowed still: photos, evidence, arrival fields, notes etc. (the offline queue's image/arrive replays), and an
-- identical replay of the "start" upsert (no field actually changes).
create or replace function public._trg_service_visits_finished_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    if old.timer_end is not null then
      raise exception 'service_visits: a finished visit cannot be deleted';
    end if;
    return old;
  end if;
  if old.timer_end is null and new.timer_end is not null then
    raise exception 'service_visits: a visit is finished only by completing it in the app';
  end if;
  if old.timer_end is not null and (
       new.timer_end is distinct from old.timer_end
    or new.timer_start is distinct from old.timer_start
    or new.technician_id is distinct from old.technician_id
    or new.ticket_id is distinct from old.ticket_id
  ) then
    raise exception 'service_visits: a finished visit''s times, technician and job cannot be changed';
  end if;
  return new;
end $$;

drop trigger if exists service_visits_finished_guard on public.service_visits;
create trigger service_visits_finished_guard before update or delete on public.service_visits
  for each row execute function public._trg_service_visits_finished_guard();

revoke all on function public._trg_service_tickets_rework_guard() from public, anon, authenticated;
revoke all on function public._trg_service_tickets_rework_delete_guard() from public, anon, authenticated;
revoke all on function public._trg_invoices_rework_guard() from public, anon, authenticated;
revoke all on function public._trg_service_visits_finished_guard() from public, anon, authenticated;
