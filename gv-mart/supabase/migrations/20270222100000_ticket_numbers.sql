-- Ticket numbers (build-docs/features/ticket-numbers.md). Tickets were shown as the first 8 chars of their uuid;
-- this gives every ticket a plain running number per org (#1, #2 ...).
--
-- * doc_counters + _next_doc_no: one counter row per (org, kind, period). The upsert locks that row until the
--   transaction ends, so parallel inserts take turns (no duplicates) and a rolled-back insert rolls the counter
--   back too (no gaps). Shared with the invoice numbers migration (kind 'invoice', period = financial year).
-- * The number is set by a BEFORE INSERT trigger, so none of the ~15 functions that create tickets is re-issued.
-- * Existing tickets are numbered in created_at, id order. Their own triggers (audit, WhatsApp milestones, rework
--   guards ...) are switched off for that one UPDATE and restored to their exact previous state afterwards.

create table public.doc_counters (
  org_id uuid not null references public.organizations (id) on delete cascade,
  kind text not null check (kind in ('ticket', 'invoice')),
  period text not null default '',
  last_no integer not null check (last_no >= 0),
  primary key (org_id, kind, period)
);
alter table public.doc_counters enable row level security;
-- no policies: only the definer functions below read or write it
revoke all on table public.doc_counters from public, anon, authenticated;

create function public._next_doc_no(p_org uuid, p_kind text, p_period text)
returns integer
language sql
volatile
security definer
set search_path = public, pg_temp
as $$
  insert into public.doc_counters as c (org_id, kind, period, last_no)
  values (p_org, p_kind, p_period, 1)
  on conflict (org_id, kind, period) do update set last_no = c.last_no + 1
  returning c.last_no
$$;
revoke execute on function public._next_doc_no(uuid, text, text) from public, anon, authenticated;

alter table public.service_tickets add column ticket_no integer;

-- backfill with the table's own triggers off; their previous enabled state is restored exactly
do $$
declare
  v_trg record;
  v_saved text[][] := '{}';
begin
  for v_trg in
    select tgname, tgenabled from pg_trigger
    where tgrelid = 'public.service_tickets'::regclass and not tgisinternal and tgenabled <> 'D'
  loop
    v_saved := v_saved || array[[v_trg.tgname::text, v_trg.tgenabled::text]];
    execute format('alter table public.service_tickets disable trigger %I', v_trg.tgname);
  end loop;

  update public.service_tickets t
  set ticket_no = n.rn
  from (select id, row_number() over (partition by org_id order by created_at, id) as rn from public.service_tickets) n
  where n.id = t.id;

  for i in 1 .. coalesce(array_length(v_saved, 1), 0) loop
    execute format('alter table public.service_tickets enable %s trigger %I',
      case v_saved[i][2] when 'A' then 'always' when 'R' then 'replica' else '' end, v_saved[i][1]);
  end loop;
end $$;

alter table public.service_tickets alter column ticket_no set not null;
alter table public.service_tickets add constraint service_tickets_org_ticket_no_key unique (org_id, ticket_no);

insert into public.doc_counters (org_id, kind, period, last_no)
select org_id, 'ticket', '', max(ticket_no) from public.service_tickets group by org_id;

-- every insert gets the next number; a value sent by the caller is ignored. Named zz_ so it runs after the other
-- BEFORE INSERT triggers (one that skips the row then wastes no number).
create function public._ticket_assign_no()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.ticket_no := public._next_doc_no(new.org_id, 'ticket', '');
  return new;
end $$;
revoke execute on function public._ticket_assign_no() from public, anon, authenticated;

create trigger zz_ticket_assign_no
before insert on public.service_tickets
for each row execute function public._ticket_assign_no();

create function public._ticket_no_immutable()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.ticket_no is distinct from old.ticket_no then
    raise exception 'A ticket number cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public._ticket_no_immutable() from public, anon, authenticated;

create trigger ticket_no_immutable
before update of ticket_no on public.service_tickets
for each row execute function public._ticket_no_immutable();

-- Customer app bookings list: the LIVE body (20260804210000 + the IST date filter from the timezone sweep; signature, grants and everything else verbatim)
-- plus 'ticket_no' in each item, and the Booking number filter also matches the ticket number (12 or #12).
-- The old uuid-prefix match stays so a code written down before still works. The rehearsal pins the live body
-- (md5 b40ffa10690258d7993534569a9a2854, read 2026-12-21) first; a difference means stop.
create or replace function public.list_my_tickets_filtered(
  p_from_date date default null,
  p_to_date date default null,
  p_product_category text default null,
  p_status ticket_status default null,
  p_amc_status amc_status default null,
  p_service_type ticket_type default null,
  p_technician_id uuid default null,
  p_booking_number text default null,
  p_search text default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_customer_id uuid;
  v_total bigint;
  v_items jsonb;
begin
  v_customer_id := public.current_customer_id();
  if v_customer_id is null then
    raise exception 'list_my_tickets_filtered: caller is not a customer';
  end if;

  with filtered as (
    select st.*
    from public.service_tickets st
    where st.customer_id = v_customer_id
      and (p_from_date is null or (st.created_at at time zone 'Asia/Kolkata')::date >= p_from_date)
      and (p_to_date is null or (st.created_at at time zone 'Asia/Kolkata')::date <= p_to_date)
      and (p_status is null or st.status = p_status)
      and (p_service_type is null or st.type = p_service_type)
      and (
        p_product_category is null
        or exists (select 1 from public.products p where p.id = st.product_id and p.category::text = p_product_category)
      )
      and (
        p_amc_status is null
        or exists (select 1 from public.amc_contracts ac where ac.id = st.contract_id and ac.status = p_amc_status)
      )
      and (
        p_technician_id is null
        or exists (select 1 from public.appointments ap where ap.ticket_id = st.id and ap.technician_id = p_technician_id)
      )
      and (
        p_booking_number is null or btrim(p_booking_number) = ''
        or st.ticket_no::text = ltrim(btrim(p_booking_number), '# ')
        or st.id::text ilike btrim(p_booking_number) || '%'
      )
      and (
        p_search is null or btrim(p_search) = ''
        or st.name_of_complaint ilike '%' || btrim(p_search) || '%'
        or st.nature_of_complaint ilike '%' || btrim(p_search) || '%'
      )
  ),
  paged as (
    select * from filtered order by created_at desc limit p_limit offset p_offset
  )
  select
    (select count(*) from filtered),
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', pg.id,
            'ticket_no', pg.ticket_no,
            'status', pg.status,
            'type', pg.type,
            'name_of_complaint', pg.name_of_complaint,
            'nature_of_complaint', pg.nature_of_complaint,
            'created_at', pg.created_at,
            'product', (
              select jsonb_build_object('id', p.id, 'name', p.name, 'category', p.category)
              from public.products p where p.id = pg.product_id
            ),
            'appointment', (
              select jsonb_build_object(
                'id', ap.id,
                'scheduled_at', ap.scheduled_at,
                'mode', ap.mode,
                'status', ap.status,
                'follow_up_flagged_at', ap.follow_up_flagged_at,
                'slot_name', slot.name,
                'slot_start_time', slot.start_time,
                'slot_end_time', slot.end_time,
                'available_from', ap.available_from,
                'available_to', ap.available_to,
                'is_narrow_window', ap.is_narrow_window,
                'technician', (
                  select jsonb_build_object('id', t.id, 'full_name', pr.full_name)
                  from public.technicians t join public.profiles pr on pr.id = t.profile_id
                  where t.id = ap.technician_id
                )
              )
              from public.appointments ap
              left join public.appointment_slots slot on slot.id = ap.slot_id
              where ap.ticket_id = pg.id
              order by ap.created_at desc limit 1
            ),
            'amc_status', (select ac.status from public.amc_contracts ac where ac.id = pg.contract_id)
          )
          order by pg.created_at desc
        )
        from paged pg
      ),
      '[]'::jsonb
    )
  into v_total, v_items;

  return jsonb_build_object('items', v_items, 'total_count', v_total);
end;
$$;

