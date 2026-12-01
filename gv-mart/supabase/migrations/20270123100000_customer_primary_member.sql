-- customer-primary-member (2026-12-01, owner: "Edit Customer can't edit some customers"). build-docs/features/customer-primary-member.md
-- The primary customer_members row IS the customer (20261216120000_primary_member_sync): Edit Customer's People step and the
-- Family panel only edit member rows. 15,630 customers have NO member row (the 16 Oct import + three live paths that
-- create a customer without one: move_lead_to_customer, _lead_apply_status, customer_auto_onboard), so their name/mobile
-- can't be edited.
-- 1. Rule: a DEFERRED constraint trigger on customers adds the primary member at commit when the customer still has no
--    member row. create_customer_with_details inserts its own members in the same transaction, so it is skipped there.
--    Values are read at commit (latest name/mobile). Member->customer sync is AFTER UPDATE only, so this insert never
--    rewrites the customer row.
-- 2. Backfill: the same insert for every existing customer with no member row (one statement, one created_at).
--    Customers that have members but none marked primary (72) are NOT touched: the Family panel's "make primary" handles them.
begin;

create or replace function public._ensure_customer_primary_member()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.customer_members (org_id, customer_id, name, mobile, email, profession, is_primary)
  select c.org_id, c.id, c.name, coalesce(c.mobile, ''),
         case when c.email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then c.email end,
         c.profession, true
    from public.customers c
   where c.id = new.id
     and not exists (select 1 from public.customer_members m where m.customer_id = c.id);
  return null;
end;
$$;
revoke all on function public._ensure_customer_primary_member() from public, anon, authenticated;

drop trigger if exists zz_ensure_primary_member on public.customers;
create constraint trigger zz_ensure_primary_member
  after insert on public.customers
  deferrable initially deferred
  for each row execute function public._ensure_customer_primary_member();

insert into public.customer_members (org_id, customer_id, name, mobile, email, profession, is_primary)
select c.org_id, c.id, c.name, coalesce(c.mobile, ''),
       case when c.email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then c.email end,
       c.profession, true
  from public.customers c
 where not exists (select 1 from public.customer_members m where m.customer_id = c.id);

commit;
