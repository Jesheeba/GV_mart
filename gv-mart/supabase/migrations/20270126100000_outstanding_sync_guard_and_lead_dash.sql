-- outstanding-sync-guard (2026-12-02, owner: "yes fix them").
-- 1. The daily cron sync-outstanding-tasks has failed every run since 2026-11-30 and never created a task:
--    _guard_customer_outstanding_task_ref (20261115100400) requires is_master(), but the cron runs with no user. The guard
--    exists to stop non-masters writing these tasks over REST, so it now applies to client sessions only
--    (current_user authenticated/anon) — the same rule guard_task_transitions uses. SECURITY DEFINER jobs (the cron, the
--    master Refresh) pass; a sales/ops user writing directly is still refused. Live md5 4f9e06b7… pinned at apply.
-- 2. _trg_lead_auto_assign_after's "lead assigned" notification shows "Name (mobile) � auto-assigned": a U+FFFD where an
--    em dash belongs. Re-created from its OWN live definition with that character replaced (grants kept). Live md5
--    85f2e95d… pinned at apply. No-op when nothing matches.
begin;

create or replace function public._guard_customer_outstanding_task_ref()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if new.ref_type = 'customer_outstanding'
     and current_user in ('authenticated', 'anon')
     and not coalesce(public.is_master(), false) then
    raise exception 'tasks: only master may create or modify a customer-outstanding task';
  end if;
  return new;
end;
$$;
revoke all on function public._guard_customer_outstanding_task_ref() from public, anon, authenticated;

do $fix$
declare
  v text := pg_get_functiondef('public._trg_lead_auto_assign_after()'::regprocedure);
begin
  if position(U&'\FFFD' in v) > 0 then
    execute replace(v, U&'\FFFD', U&'\2014');
  end if;
end
$fix$;

commit;
