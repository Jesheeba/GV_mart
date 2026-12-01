-- fix(purge-test-organisation) 2026-12-01: purge_test_organisation() failed on EVERY organisation, because each new
-- organisation is seeded with system expense categories and _guard_expense_category_system_locked refused to let the
-- organisation cascade delete them ("a system category cannot be deleted").
-- Fix: the guard lets a system category go ONLY during the purge — the same gate audit_log uses
-- (20261011110000): running as the owner role, app.audit_purge_ok = '1' (set only inside purge_test_organisation,
-- which refuses anything but "__TEST_" organisations), AND the organisation row already gone (= the org cascade).
-- Every other path (RPCs, direct writes, the purge's own earlier deletes) is refused exactly as before.
-- Re-issued from the LIVE body (md5 57457d510ced5ed87f6c1d5a336a1277); only the marked lines are new.

do $guard$
begin
  if (select count(*) from pg_proc where proname = '_guard_expense_category_system_locked') <> 1
     or (select md5(pg_get_functiondef(p.oid)) from pg_proc p where p.proname = '_guard_expense_category_system_locked')
        <> '57457d510ced5ed87f6c1d5a336a1277' then
    raise exception '_guard_expense_category_system_locked changed since this migration was written - stop, re-derive from the live body';
  end if;
end
$guard$;

CREATE OR REPLACE FUNCTION public._guard_expense_category_system_locked()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if tg_op = 'DELETE' then
    -- NEW: test-organisation purge only (see header)
    if old.is_system
       and current_user = 'postgres'
       and coalesce(current_setting('app.audit_purge_ok', true), '') = '1'
       and not exists (select 1 from public.organizations where id = old.org_id) then
      return old;
    end if;
    -- /NEW
    if old.is_system then
      raise exception 'expense_categories: a system category cannot be deleted';
    end if;
    return old;
  end if;
  if old.is_system and (
    new.name is distinct from old.name
    or new.is_active is distinct from old.is_active
    or new.is_system is distinct from old.is_system
    or new.enum_value is distinct from old.enum_value
    or new.org_id is distinct from old.org_id
  ) then
    raise exception 'expense_categories: a system category cannot be renamed, deactivated, deleted, moved to another organisation, or have its system flag or enum mapping changed';
  end if;
  return new;
end;
$function$;

revoke all on function public._guard_expense_category_system_locked() from public, anon, authenticated;
