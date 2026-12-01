-- Audit 2026-12-01, item 5 (build-docs/features/audit-task-accountability-gaps.md).
-- guard_task_transitions from the LIVE body (= 20270120100100) with two changes:
--   1. Owner decision D1: an assignee who reassigns their task does not become its assigner (original assigner stays).
--   2. A completed task's deadline, and a verified task's title/description, are locked (send back first).
-- Trigger binding unchanged (aa_guard_task_transitions). Not SECURITY DEFINER, as before.

CREATE OR REPLACE FUNCTION public.guard_task_transitions()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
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
    -- owner D1 (audit 2026-12-01): whoever reassigns becomes accountable, EXCEPT the current assignee handing the task on:
    -- then the original assigner keeps it (cancel, verify, deadline). Otherwise an assignee could make themselves the
    -- "assigner" of their own task and cancel it or have a colleague verify it.
    new.assigned_by := case when v_reassigned and new.assignee_id is not null and v_me is distinct from old.assignee_id
                            then v_me else old.assigned_by end;

    -- audit 2026-12-01: a finished task's record is fixed. The deadline cannot move after completion (it would turn
    -- "late" into "on time"), and a verified task's title/description cannot be rewritten. Send it back first.
    if old.status = 'done' and new.status = 'done'
       and (new.due_date is distinct from old.due_date or new.due_at is distinct from old.due_at) then
      raise exception 'tasks: the deadline of a completed task cannot be changed, send it back first';
    end if;
    if old.verified_at is not null and new.status = 'done'
       and (new.title is distinct from old.title or new.description is distinct from old.description) then
      raise exception 'tasks: a verified task cannot be edited';
    end if;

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
$function$;

-- D1 hand-off path. After handing a task on, the old assignee is neither its assignee nor its assigner, so RLS
-- (tasks_select_internal) no longer shows them the row and Postgres rejects their plain UPDATE. This function does the
-- hand-off with the same checks the guard applies to a client, and leaves assigned_by untouched (D1). Runs as owner, so
-- guard_task_transitions treats it as a system path: it stamps assigned_at and clears started_at (reassignment).
create or replace function public.hand_off_task(p_task_id uuid, p_assignee_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_me uuid := auth.uid();
  v_task record;
begin
  select id, org_id, assignee_id, status into v_task
    from public.tasks where id = p_task_id and org_id = public.current_org_id() for update;
  if not found then
    raise exception 'tasks: task not found' using errcode = 'P0002';
  end if;
  if v_task.assignee_id is distinct from v_me then
    raise exception 'tasks: only the person this task is assigned to can hand it on' using errcode = '42501';
  end if;
  if v_task.status not in ('open', 'rolled') then
    raise exception 'tasks: only an open task can be handed on';
  end if;
  if p_assignee_id is null or p_assignee_id = v_me then
    raise exception 'tasks: choose someone else to hand this task to';
  end if;
  -- same pool as list_task_people's is_active (who can still be assigned work)
  if not exists (
    select 1 from public.profiles p
    where p.id = p_assignee_id and p.org_id = v_task.org_id and p.is_active
      and p.role in ('master', 'operation_admin', 'sales_admin', 'technician')
      and (p.role <> 'technician' or exists (select 1 from public.technicians t where t.profile_id = p.id and t.is_active))
  ) then
    raise exception 'tasks: that person cannot be assigned tasks';
  end if;
  update public.tasks set assignee_id = p_assignee_id where id = p_task_id;
end;
$$;
revoke all on function public.hand_off_task(uuid, uuid) from public, anon;
grant execute on function public.hand_off_task(uuid, uuid) to authenticated;
