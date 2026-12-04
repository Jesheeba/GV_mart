-- sale-review-member (owner 2026-12-04): a Google review logged for a family member records WHO logged it
-- (staff, server-side from auth.uid(), never client-supplied) and, when logged at New Sale, WHICH sale
-- (its primary invoice — there is no sales table). build-docs/features/sale-review-member.md
--
-- One BEFORE INSERT/UPDATE trigger covers every write path (Customer Detail, New Sale, technician RPC);
-- no new RPC, existing customer_members RLS still decides who may write at all.

alter table public.customer_members
  add column if not exists google_review_logged_by uuid
    constraint customer_members_google_review_logged_by_fkey references public.profiles(id) on delete set null,
  add column if not exists google_review_invoice_id uuid
    constraint customer_members_google_review_invoice_id_fkey references public.invoices(id) on delete set null;

create or replace function public.customer_members_review_attribution()
returns trigger
language plpgsql
security definer -- the invoice check must not be hidden by the caller's invoices RLS
set search_path = public
as $$
declare
  v_old_stars smallint := case when tg_op = 'UPDATE' then old.google_review_stars end;
  v_old_invoice uuid := case when tg_op = 'UPDATE' then old.google_review_invoice_id end;
  v_old_by uuid := case when tg_op = 'UPDATE' then old.google_review_logged_by end;
begin
  if new.google_review_stars is not distinct from v_old_stars
     and new.google_review_invoice_id is not distinct from v_old_invoice then
    -- review untouched: attribution can't be edited on its own
    new.google_review_logged_by := v_old_by;
    return new;
  end if;

  if new.google_review_stars is null then
    new.google_review_logged_by := null;
    new.google_review_invoice_id := null;
    return new;
  end if;

  -- re-logged without naming a sale (Customer Detail, technician): not tied to the previous sale
  if tg_op = 'UPDATE' and new.google_review_invoice_id is not distinct from v_old_invoice then
    new.google_review_invoice_id := null;
  end if;

  if new.google_review_invoice_id is not null and not exists (
    select 1 from public.invoices i
    where i.id = new.google_review_invoice_id and i.org_id = new.org_id and i.customer_id = new.customer_id
  ) then
    raise exception 'customer_members: Google review invoice must belong to this customer' using errcode = '23514';
  end if;

  new.google_review_logged_by := auth.uid();
  new.google_review_logged_at := now();
  return new;
end
$$;

revoke all on function public.customer_members_review_attribution() from public, anon, authenticated;

drop trigger if exists customer_members_review_attribution on public.customer_members;
create trigger customer_members_review_attribution
  before insert or update on public.customer_members
  for each row execute function public.customer_members_review_attribution();
