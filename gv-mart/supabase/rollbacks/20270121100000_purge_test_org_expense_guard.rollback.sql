-- Rollback of 20270121100000: restores the live body from before (md5 57457d510ced5ed87f6c1d5a336a1277).
CREATE OR REPLACE FUNCTION public._guard_expense_category_system_locked()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if tg_op = 'DELETE' then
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
