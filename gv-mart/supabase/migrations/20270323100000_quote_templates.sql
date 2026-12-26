-- quote-templates (2026-12-26). Spec: build-docs/features/quote-templates.md
-- APPLIED LIVE 2026-12-26. Needs 20270321100000_quote_line_pricing (uses _clean_quote_content).
-- Additive only. The app hides its new screens until these columns exist, so app and migration can go in any order.
--
-- 1. products.quote_template: spec rows, inclusions, exclusions, clauses, advance copied onto a quote. Cleaned by a trigger.
-- 2. settings.quote_advance_type / quote_advance_value: the default advance (both empty = none).
-- 3. quote_clauses: saved terms. Staff read, master writes.
-- Products and settings are already master-write only.

begin;

alter table public.products add column quote_template jsonb not null default '{}'::jsonb;
comment on column public.products.quote_template is
  'Copied onto a quotation when the product is added: {specs, inclusions, exclusions, clauses, advance}. Customers can read product rows: no internal notes here.';

-- SECURITY DEFINER: _clean_quote_content is closed to app users. Reads and writes nothing but NEW.
create function public._trg_clean_quote_template() returns trigger
language plpgsql security definer set search_path to 'public' as $$
declare v_bad text;
begin
  if jsonb_typeof(new.quote_template) is distinct from 'object' then raise exception 'quote template must be an object'; end if;
  select min(k) into v_bad from jsonb_object_keys(new.quote_template) k
   where k not in ('specs', 'inclusions', 'exclusions', 'clauses', 'advance');
  if v_bad is not null then raise exception 'quote template: unknown field %', v_bad; end if;
  new.quote_template := public._clean_quote_content(new.quote_template - 'advance', 'line')
    || public._clean_quote_content(jsonb_build_object('advance', new.quote_template -> 'advance'), 'quote');
  return new;
end;
$$;
revoke all on function public._trg_clean_quote_template() from public, anon, authenticated;
create trigger products_clean_quote_template before insert or update of quote_template on public.products
  for each row execute function public._trg_clean_quote_template();

alter table public.settings
  add column quote_advance_type text,
  add column quote_advance_value numeric(12, 2),
  add constraint settings_quote_advance_valid check (
    (quote_advance_type is null and quote_advance_value is null)
    or (quote_advance_type is not null and quote_advance_value is not null
        and quote_advance_type in ('percent', 'amount') and quote_advance_value > 0
        and quote_advance_value <> 'NaN'::numeric and (quote_advance_type = 'amount' or quote_advance_value <= 100)));

create table public.quote_clauses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  kind text not null default 'other' check (kind in ('payment', 'delivery', 'warranty', 'other')),
  title text not null check (btrim(title) <> '' and length(title) <= 120),
  body text not null check (btrim(body) <> '' and length(body) <= 2000),
  is_default boolean not null default false,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on column public.quote_clauses.is_default is 'Added to every new quotation. Off = only offered in the list.';
create index quote_clauses_org_id_idx on public.quote_clauses (org_id, sort_order);
create trigger set_updated_at before update on public.quote_clauses for each row execute function public.set_updated_at();

alter table public.quote_clauses enable row level security;
create policy quote_clauses_select_staff on public.quote_clauses
  for select using (org_id = public.current_org_id() and public.is_staff());
create policy quote_clauses_write_master on public.quote_clauses for all
  using (org_id = public.current_org_id() and public.is_master())
  with check (org_id = public.current_org_id() and public.is_master());
revoke all on public.quote_clauses from public, anon, authenticated;
grant select, insert, update, delete on public.quote_clauses to authenticated;
grant all on public.quote_clauses to service_role;

-- Starter wording. is_default stays off: the master checks the text and switches each one on.
insert into public.quote_clauses (org_id, kind, title, body, sort_order)
select o.id, c.kind, c.title, c.body, c.n
  from public.organizations o
 cross join (values
   (1, 'payment', 'Payment', '{advance} advance with the order. Balance {balance} on installation.'),
   (2, 'delivery', 'Delivery', 'Within 3 days of receiving the advance.'),
   (3, 'warranty', 'Warranty', 'As per the manufacturer''s warranty terms.')) as c(n, kind, title, body);

notify pgrst, 'reload schema';
commit;
