-- Invoice numbers (build-docs/features/invoice-numbers.md). Bills were shown as the first 8 chars of their uuid, which is
-- not a GST serial (CGST Rule 46(b): consecutive, <= 16 characters, unique for the financial year).
--
-- * Number = <financial year>/<n>, e.g. 2026-27/1; n restarts every 1 April (Asia/Kolkata). Max 13 characters.
-- * Bills of test customers (customers.is_test) use their own series TEST/<n>, so test bills never take or leave gaps
--   in the real GST series.
-- * Uses doc_counters / _next_doc_no from 20270222100000 (kind 'invoice', period = the year label or 'TEST'): row lock,
--   so no duplicates, and a rolled-back bill rolls its number back too (no gaps).
-- * Set by a BEFORE INSERT trigger, so none of the functions that create bills is re-issued. Cannot be changed later.
-- * Existing bills are numbered per org and year in created_at, id order, with the table's own triggers off for that
--   one UPDATE (audit, cancellation guards ...) and restored to their exact previous state afterwards.

create function public._fy_label(p_ts timestamptz)
returns text
language sql
stable
set search_path = public, pg_temp
as $$
  select y::text || '-' || lpad(((y + 1) % 100)::text, 2, '0')
  from (
    select extract(year from d)::int - case when extract(month from d) < 4 then 1 else 0 end as y
    from (select (p_ts at time zone 'Asia/Kolkata')::date as d) s0
  ) s1
$$;
revoke execute on function public._fy_label(timestamptz) from public, anon, authenticated;

alter table public.invoices add column invoice_fy text, add column invoice_seq integer;

do $$
declare
  v_trg record;
  v_saved text[][] := '{}';
begin
  for v_trg in
    select tgname, tgenabled from pg_trigger
    where tgrelid = 'public.invoices'::regclass and not tgisinternal and tgenabled <> 'D'
  loop
    v_saved := v_saved || array[[v_trg.tgname::text, v_trg.tgenabled::text]];
    execute format('alter table public.invoices disable trigger %I', v_trg.tgname);
  end loop;

  update public.invoices i
  set invoice_fy = n.fy, invoice_seq = n.rn
  from (
    select s.id, s.fy, row_number() over (partition by s.org_id, s.fy order by s.created_at, s.id) as rn
    from (
      select i2.id, i2.org_id, i2.created_at,
             case when c.is_test then 'TEST' else public._fy_label(i2.created_at) end as fy
      from public.invoices i2
      join public.customers c on c.id = i2.customer_id
    ) s
  ) n
  where n.id = i.id;

  for i in 1 .. coalesce(array_length(v_saved, 1), 0) loop
    execute format('alter table public.invoices enable %s trigger %I',
      case v_saved[i][2] when 'A' then 'always' when 'R' then 'replica' else '' end, v_saved[i][1]);
  end loop;
end $$;

alter table public.invoices alter column invoice_fy set not null, alter column invoice_seq set not null;
alter table public.invoices add constraint invoices_org_fy_seq_key unique (org_id, invoice_fy, invoice_seq);
alter table public.invoices add column invoice_no text generated always as (invoice_fy || '/' || invoice_seq::text) stored;

insert into public.doc_counters (org_id, kind, period, last_no)
select org_id, 'invoice', invoice_fy, max(invoice_seq) from public.invoices group by org_id, invoice_fy;

-- every insert gets the next number of its year (or TEST); values sent by the caller are ignored. Named zz_ so it runs
-- after the other BEFORE INSERT triggers (one that skips the row then wastes no number).
create function public._invoice_assign_no()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.invoice_fy := case
    when (select c.is_test from public.customers c where c.id = new.customer_id) then 'TEST'
    else public._fy_label(coalesce(new.created_at, now()))
  end;
  new.invoice_seq := public._next_doc_no(new.org_id, 'invoice', new.invoice_fy);
  return new;
end $$;
revoke execute on function public._invoice_assign_no() from public, anon, authenticated;

create trigger zz_invoice_assign_no
before insert on public.invoices
for each row execute function public._invoice_assign_no();

create function public._invoice_no_immutable()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.invoice_fy is distinct from old.invoice_fy or new.invoice_seq is distinct from old.invoice_seq then
    raise exception 'An invoice number cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public._invoice_no_immutable() from public, anon, authenticated;

create trigger invoice_no_immutable
before update of invoice_fy, invoice_seq on public.invoices
for each row execute function public._invoice_no_immutable();
