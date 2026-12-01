-- Task accountability, part B. Design: build-docs/features/task-accountability.md. Needs part A (20270120100000) applied and
-- committed first ('cancelled' enum value).
--
-- Lifecycle (stored -> shown):
--   status open, no assignee                 -> Open
--   status open, assignee, started_at null   -> Assigned
--   status open, started_at set              -> In Progress   (Start button; NOT a new status, see part A)
--   status done                              -> Completed     (verified_at set -> Verified)
--   status cancelled                         -> Cancelled     (status_reason + cancelled_by + cancelled_at; final)
--   Overdue / On time / Late / Pending are derived in the app from due_at / due_date and completed_at, never stored.
--
-- Who may do what (signed-in users; service role and SECURITY DEFINER paths keep doing what they do today and only get stamped):
--   Start      : the assignee, on an open task.
--   Complete   : the assignee, only after Start (unassigned task: operations); purchase-order task: master (kept from 20261101100000);
--                proof_required -> at least one file under task-proofs/<org>/<task>/.
--   Verify     : the assigner (accountable partner), on a completed task that needs it; never the assignee; operations stand in
--                when the assigner's profile is inactive. Needed only when the assigner is a person other than the assignee
--                (owner 2026-11-30: system tasks and self-assigned tasks need no verification).
--   Send back  : done -> open with a reason: the assigner or operations; the assignee too while unverified (finished by mistake).
--                started_at is kept, so the task goes back to In Progress.
--   Cancel     : the assigner or operations, from open, with a reason. A completed task is sent back, not cancelled.
--   Reassign   : the person who reassigns becomes the accountable partner (owner 2026-11-30); the task goes back to Assigned.
--   Delete     : nobody, through the API (owner 2026-11-30). Organisation purge still cascades.
-- The stamps (assigned_at, started_at, completed_at, verified_*, cancelled_*, verification_required) are written by this trigger
-- only; a client's own values are ignored. A client asks to Start by setting started_at, to Verify by setting verified_at.
--
-- Rollback: supabase/rollbacks/20270120100100_task_accountability.rollback.sql

begin;

-- 1. columns ---------------------------------------------------------------------------------------------------------------
alter table public.tasks
  add column if not exists assigned_at timestamptz,
  add column if not exists started_at timestamptz,
  add column if not exists completed_at timestamptz,
  add column if not exists verification_required boolean not null default false,
  add column if not exists verified_at timestamptz,
  add column if not exists verified_by uuid references public.profiles (id) on delete set null,
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancelled_by uuid references public.profiles (id) on delete set null,
  add column if not exists status_reason text,
  add column if not exists proof_required boolean not null default false;

-- 2. the transition guard (replaces guard_task_completion) ------------------------------------------------------------------
create or replace function public.guard_task_transitions()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_client boolean := current_user in ('authenticated', 'anon');
  v_me uuid := auth.uid();
  v_now timestamptz := now();
  v_reassigned boolean;
  v_start boolean := false;
  v_verify boolean := false;
begin
  if tg_op = 'INSERT' then
    if v_client then
      if new.status = 'done' and new.assignee_id is distinct from v_me then
        raise exception 'tasks: a task cannot be created already finished for someone else';
      end if;
      if new.status = 'cancelled' then
        raise exception 'tasks: a new task cannot be created cancelled';
      end if;
      new.assigned_by := v_me;  -- the creator is the accountable partner
      new.started_at := null;
      new.completed_at := null;
      new.verification_required := false;
      new.verified_at := null;
      new.verified_by := null;
      new.cancelled_at := null;
      new.cancelled_by := null;
      new.status_reason := null;
    end if;
    if new.assignee_id is null then
      new.assigned_at := null;
    elsif v_client or new.assigned_at is null then
      new.assigned_at := v_now;
    end if;
    if new.status = 'done' then
      new.completed_at := coalesce(new.completed_at, v_now);
    end if;
    return new;
  end if;

  v_reassigned := new.assignee_id is distinct from old.assignee_id;

  if v_client then
    if old.status = 'cancelled' then
      raise exception 'tasks: a cancelled task cannot be changed';
    end if;

    v_start := old.started_at is null and new.started_at is not null;
    v_verify := old.verified_at is null and new.verified_at is not null;
    new.assigned_at := old.assigned_at;
    new.started_at := old.started_at;
    new.completed_at := old.completed_at;
    new.verification_required := old.verification_required;
    new.verified_at := old.verified_at;
    new.verified_by := old.verified_by;
    new.cancelled_at := old.cancelled_at;
    new.cancelled_by := old.cancelled_by;
    if new.status is not distinct from old.status then
      new.status_reason := old.status_reason;  -- a reason only travels with a cancel or a send back
    end if;

    -- owner 2026-12-01: on a task someone else assigned, the deadline, priority and proof rule belong to the assigner (or operations),
    -- so an assignee cannot move a deadline to avoid showing as late. Self-assigned tasks are unaffected (assigner = assignee).
    if (new.proof_required is distinct from old.proof_required or new.due_date is distinct from old.due_date
        or new.due_at is distinct from old.due_at or new.priority is distinct from old.priority)
       and v_me is distinct from old.assigned_by and not public.is_ops_staff() then
      raise exception 'tasks: only the person who assigned this task can change its deadline, priority or proof rule';
    end if;

    if v_reassigned and old.status = 'done' then
      raise exception 'tasks: a completed task cannot be reassigned';
    end if;
    new.assigned_by := case when v_reassigned and new.assignee_id is not null then v_me else old.assigned_by end;

    if v_start then
      if v_reassigned or old.assignee_id is distinct from v_me then
        raise exception 'tasks: only the person this task is assigned to can start it';
      end if;
      if old.status not in ('open', 'rolled') or new.status not in ('open', 'rolled') then
        raise exception 'tasks: only an open task can be started';
      end if;
      new.started_at := v_now;
    end if;

    if new.status is distinct from old.status then
      if new.status = 'done' then
        if old.assignee_id is not null then
          if old.assignee_id is distinct from v_me then
            raise exception 'tasks: only the person a task is assigned to can mark it finished';
          end if;
          if old.started_at is null then
            raise exception 'tasks: press Start before marking the task complete';
          end if;
        elsif not public.is_ops_staff() then
          raise exception 'tasks: only operations can finish a task that has no assignee';
        end if;
        -- both the old and the NEW ref_type: changing a task's ref_type in the same update must not slip past the rule
        if (old.ref_type = 'purchase_order' or new.ref_type = 'purchase_order') and not public.is_master() then
          raise exception 'tasks: only a master can finish a purchase-order task';
        end if;
        if old.proof_required and not exists (
          select 1 from storage.objects o
          where o.bucket_id = 'task-proofs' and o.name like old.org_id::text || '/' || old.id::text || '/%'
        ) then
          raise exception 'tasks: upload a proof before marking this task complete';
        end if;
      elsif new.status = 'cancelled' then
        if old.status = 'done' then
          raise exception 'tasks: a completed task cannot be cancelled, send it back instead';
        end if;
        if not (public.is_ops_staff() or v_me is not distinct from old.assigned_by) then
          raise exception 'tasks: only the person who assigned this task or operations can cancel it';
        end if;
      elsif old.status = 'done' then
        if not (public.is_ops_staff() or v_me is not distinct from old.assigned_by
                or (v_me is not distinct from old.assignee_id and old.verified_at is null)) then
          raise exception 'tasks: only the person who assigned this task or operations can send it back';
        end if;
        if coalesce(btrim(new.status_reason), '') = '' then
          raise exception 'tasks: give a reason for sending the task back';
        end if;
      end if;
    end if;

    if v_verify then
      if old.status <> 'done' or new.status <> 'done' then
        raise exception 'tasks: only a completed task can be verified';
      end if;
      if not old.verification_required then
        raise exception 'tasks: this task does not need verification';
      end if;
      if v_me is not distinct from old.assignee_id then
        raise exception 'tasks: you cannot verify your own work';
      end if;
      if v_me is distinct from old.assigned_by and not (
        public.is_ops_staff()
        and not exists (select 1 from public.profiles p where p.id = old.assigned_by and p.is_active)
      ) then
        raise exception 'tasks: only the person who assigned this task can verify it';
      end if;
      new.verified_at := v_now;
      new.verified_by := v_me;
    end if;
  end if;

  -- stamps, every path
  if v_reassigned then
    new.assigned_at := case when new.assignee_id is not null then v_now end;
    new.started_at := null;
  end if;
  if new.status is distinct from old.status then
    if new.status = 'done' then
      new.completed_at := v_now;
      new.verification_required := v_client and new.assignee_id is not null and new.assigned_by is not null
                                   and new.assigned_by is distinct from new.assignee_id;
      new.verified_at := null;
      new.verified_by := null;
      new.status_reason := null;
    elsif old.status = 'done' then
      new.completed_at := null;
      new.verification_required := false;
      new.verified_at := null;
      new.verified_by := null;
    end if;
    if new.status = 'cancelled' then
      if coalesce(btrim(new.status_reason), '') = '' then
        raise exception 'tasks: give a reason for cancelling the task';
      end if;
      new.cancelled_at := v_now;
      new.cancelled_by := v_me;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_task_transitions() from public, anon, authenticated;

drop trigger if exists aa_guard_task_completion on public.tasks;
drop function if exists public.guard_task_completion();
drop trigger if exists aa_guard_task_transitions on public.tasks;
create trigger aa_guard_task_transitions
  before insert or update on public.tasks
  for each row execute function public.guard_task_transitions();

-- 3. history: Start, Verify, and the reason on a cancel / send back ---------------------------------------------------------
alter table public.task_logs drop constraint if exists task_logs_kind_check;
alter table public.task_logs add constraint task_logs_kind_check
  check (kind in ('note', 'reassigned', 'status', 'due_moved', 'started', 'verified'));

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
  if new.started_at is not null and old.started_at is null then
    insert into public.task_logs (org_id, task_id, kind, created_by, actor_name)
    values (new.org_id, new.id, 'started', auth.uid(), v_actor);
  end if;
  if new.status is distinct from old.status then
    insert into public.task_logs (org_id, task_id, kind, created_by, actor_name, from_value, to_value, note)
    values (new.org_id, new.id, 'status', auth.uid(), v_actor, old.status::text, new.status::text,
            case when new.status = 'cancelled' or old.status = 'done' then nullif(btrim(new.status_reason), '') end);
  end if;
  if new.verified_at is not null and old.verified_at is null then
    insert into public.task_logs (org_id, task_id, kind, created_by, actor_name)
    values (new.org_id, new.id, 'verified', auth.uid(), v_actor);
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
  after update of assignee_id, status, due_date, started_at, verified_at on public.tasks
  for each row execute function public._trg_task_log_changes();

-- 4. in-app notifications: completed -> assigner (verify), cancelled / sent back -> assignee ----------------------------------
create or replace function public._notify_task_lifecycle()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := (select p.full_name from public.profiles p where p.id = auth.uid());
begin
  if new.status = 'done' and old.status is distinct from 'done' and new.verification_required then
    insert into public.notifications (org_id, user_id, type, title, body, ref_id)
    values (new.org_id, new.assigned_by, 'task_completed', 'Task completed, please verify',
            new.title || coalesce(' (' || v_actor || ')', ''), new.id);
  elsif new.status = 'cancelled' and old.status is distinct from 'cancelled'
        and new.assignee_id is not null and new.assignee_id is distinct from auth.uid() then
    insert into public.notifications (org_id, user_id, type, title, body, ref_id)
    values (new.org_id, new.assignee_id, 'task_cancelled', 'Task cancelled',
            new.title || ': ' || coalesce(new.status_reason, '') || coalesce(' (' || v_actor || ')', ''), new.id);
  elsif old.status = 'done' and new.status = 'open'
        and new.assignee_id is not null and new.assignee_id is distinct from auth.uid() then
    insert into public.notifications (org_id, user_id, type, title, body, ref_id)
    values (new.org_id, new.assignee_id, 'task_sent_back', 'Task sent back',
            new.title || ': ' || coalesce(new.status_reason, '') || coalesce(' (' || v_actor || ')', ''), new.id);
  end if;
  return new;
end;
$$;
revoke all on function public._notify_task_lifecycle() from public, anon, authenticated;
drop trigger if exists tasks_notify_lifecycle on public.tasks;
create trigger tasks_notify_lifecycle
  after update of status on public.tasks
  for each row execute function public._notify_task_lifecycle();

-- 5. no delete ----------------------------------------------------------------------------------------------------------------
drop policy if exists tasks_delete_ops on public.tasks;
drop policy if exists tasks_write_ops on public.tasks;
revoke delete on public.tasks from anon, authenticated;

-- 6. proof files: task-proofs/<org_id>/<task_id>/<file>; permanent (no update or delete policy) -------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('task-proofs', 'task-proofs', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;

drop policy if exists task_proofs_storage_insert on storage.objects;
create policy task_proofs_storage_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'task-proofs'
  and (storage.foldername(name))[1] = public.current_org_id()::text
  and exists (
    select 1 from public.tasks t
    where t.id::text = (storage.foldername(name))[2] and t.org_id = public.current_org_id()
      and t.assignee_id = auth.uid() and t.status = 'open'
  )
);
drop policy if exists task_proofs_storage_select on storage.objects;
create policy task_proofs_storage_select on storage.objects for select to authenticated using (
  bucket_id = 'task-proofs'
  and (storage.foldername(name))[1] = public.current_org_id()::text
  and exists (select 1 from public.tasks t where t.id::text = (storage.foldername(name))[2])  -- the caller's own tasks policy decides
);

-- 7. existing rows: no trigger may fire (it would bump updated_at, and the master-only outstanding-task guard rejects this path) --
alter table public.tasks disable trigger user;
update public.tasks t
  set assigned_at = coalesce(
    (select max(l.created_at) from public.task_logs l where l.task_id = t.id and l.kind = 'reassigned' and l.to_user = t.assignee_id),
    t.created_at)
  where t.assignee_id is not null;
update public.tasks t
  set completed_at = coalesce(
    (select max(l.created_at) from public.task_logs l where l.task_id = t.id and l.kind = 'status' and l.to_value = 'done'),
    t.updated_at)
  where t.status = 'done';
alter table public.tasks enable trigger user;
-- existing completed tasks keep verification_required = false: they finished before verification existed

-- 8. invariants ---------------------------------------------------------------------------------------------------------------
alter table public.tasks
  add constraint tasks_status_reason_len check (status_reason is null or char_length(btrim(status_reason)) between 1 and 500),
  add constraint tasks_done_has_completed_at check (status <> 'done' or completed_at is not null),
  add constraint tasks_verified_only_when_done check (verified_at is null or status = 'done'),
  add constraint tasks_cancelled_has_reason check (status <> 'cancelled' or (cancelled_at is not null and status_reason is not null));

commit;
