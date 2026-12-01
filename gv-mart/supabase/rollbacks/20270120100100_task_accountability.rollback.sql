-- Rollback for 20270120100100_task_accountability. Restores the 20261101100000 completion guard, the 20261103100000 log trigger,
-- ops-only delete, and drops the new columns. NOT reversible: the 'cancelled' enum value (part A) stays; rows already cancelled keep
-- status 'cancelled' (decide by hand before running: e.g. set them back to 'open'). task-proofs bucket and its files are kept.
begin;

drop trigger if exists tasks_notify_lifecycle on public.tasks;
drop function if exists public._notify_task_lifecycle();
drop trigger if exists aa_guard_task_transitions on public.tasks;
drop function if exists public.guard_task_transitions();

-- 1. completion guard --------------------------------------------------------------------------------------------------
create or replace function public.guard_task_completion()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  -- service role, SECURITY DEFINER jobs and the owner connection are not subject to this rule
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status = 'done' and new.assignee_id is distinct from auth.uid() then
      raise exception 'tasks: a task cannot be created already finished for someone else';
    end if;
    return new;
  end if;

  if new.status = 'done' and old.status is distinct from 'done' then
    if old.assignee_id is not null then
      if old.assignee_id is distinct from auth.uid() then
        raise exception 'tasks: only the person a task is assigned to can mark it finished';
      end if;
    elsif not public.is_ops_staff() then
      raise exception 'tasks: only operations can finish a task that has no assignee';
    end if;
    -- both the old and the NEW ref_type: changing a task's ref_type in the same update must not slip past the rule
    if (old.ref_type = 'purchase_order' or new.ref_type = 'purchase_order') and not public.is_master() then
      raise exception 'tasks: only a master can finish a purchase-order task';
    end if;
  elsif old.status = 'done' and new.status is distinct from 'done' then
    if old.assignee_id is distinct from auth.uid() and not public.is_ops_staff() then
      raise exception 'tasks: only the assignee or operations can re-open a finished task';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_task_completion() from public, anon, authenticated;

drop trigger if exists aa_guard_task_completion on public.tasks;
create trigger aa_guard_task_completion
  before insert or update on public.tasks
  for each row execute function public.guard_task_completion();

create or replace function public._trg_task_log_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := (select p.full_name from public.profiles p where p.id = auth.uid());
begin
  if new.assignee_id is distinct from old.assignee_id then
    insert into public.task_logs (org_id, task_id, kind, created_by, actor_name, from_user, to_user, from_name, to_name)
    values (new.org_id, new.id, 'reassigned', auth.uid(), v_actor, old.assignee_id, new.assignee_id,
            (select p.full_name from public.profiles p where p.id = old.assignee_id),
            (select p.full_name from public.profiles p where p.id = new.assignee_id));
  end if;
  if new.status is distinct from old.status then
    insert into public.task_logs (org_id, task_id, kind, created_by, actor_name, from_value, to_value)
    values (new.org_id, new.id, 'status', auth.uid(), v_actor, old.status::text, new.status::text);
  end if;
  if new.due_date is distinct from old.due_date then
    insert into public.task_logs (org_id, task_id, kind, created_by, actor_name, from_value, to_value)
    values (new.org_id, new.id, 'due_moved', auth.uid(), v_actor, old.due_date::text, new.due_date::text);
  end if;
  return new;
end;
$$;
revoke all on function public._trg_task_log_changes() from public, anon, authenticated;
drop trigger if exists zz_tasks_log_changes on public.tasks;
create trigger zz_tasks_log_changes
  after update of assignee_id, status, due_date on public.tasks
  for each row execute function public._trg_task_log_changes();

delete from public.task_logs where kind in ('started', 'verified');  -- postgres path: the immutability trigger lets it through
alter table public.task_logs drop constraint if exists task_logs_kind_check;
alter table public.task_logs add constraint task_logs_kind_check check (kind in ('note', 'reassigned', 'status', 'due_moved'));

grant delete on public.tasks to authenticated;
drop policy if exists tasks_delete_ops on public.tasks;
create policy tasks_delete_ops on public.tasks
  for delete using (org_id = public.current_org_id() and public.is_ops_staff());

drop policy if exists task_proofs_storage_insert on storage.objects;
drop policy if exists task_proofs_storage_select on storage.objects;

alter table public.tasks
  drop constraint if exists tasks_status_reason_len,
  drop constraint if exists tasks_done_has_completed_at,
  drop constraint if exists tasks_verified_only_when_done,
  drop constraint if exists tasks_cancelled_has_reason,
  drop column if exists assigned_at,
  drop column if exists started_at,
  drop column if exists completed_at,
  drop column if exists verification_required,
  drop column if exists verified_at,
  drop column if exists verified_by,
  drop column if exists cancelled_at,
  drop column if exists cancelled_by,
  drop column if exists status_reason,
  drop column if exists proof_required;

commit;
