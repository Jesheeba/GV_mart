-- DB tests for 20270120100100_task_accountability (needs 20270120100000 applied first). Check names map to the acceptance criteria in
-- build-docs/features/task-accountability.md (AC1..AC6). Run only through the rehearsal builder (migration B + this file, one request,
-- ends in an unconditional RAISE so everything rolls back). Throwaway __TEST_ organisations only.
create temp table res (n serial, line text);
grant all on res to public;
grant usage on sequence res_n_seq to public;
-- 20261024100000 (applied live) runs `alter default privileges for role postgres revoke execute on functions from public`, globally. That also
-- removes PUBLIC execute from the helper functions below, which live in pg_temp and are called after `set local role authenticated`. This default
-- makes every function created here executable again, including helpers added later. (pg_temp is not a name ALTER DEFAULT PRIVILEGES accepts, so
-- the session's real temporary schema is looked up. The setting is rolled back with the wrapper, and disappears with the session otherwise.)
do $g$ begin execute format('alter default privileges in schema %s grant execute on functions to public', pg_my_temp_schema()::regnamespace); end $g$;
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
create function pg_temp.mkuser(p_role text, p_org uuid) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '__t_' || p_role || '_' || v || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
  insert into public.profiles (id, org_id, full_name, role, is_active) values (v, p_org, '__TEST_ ' || p_role, p_role::public.user_role, true)
    on conflict (id) do update set role = excluded.role, is_active = true, org_id = excluded.org_id;
  return v;
end $f$;
create function pg_temp.as_user(p_uid uuid) returns void language plpgsql as $f$
begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $f$;
create function pg_temp.as_anon() returns void language plpgsql as $f$
begin perform set_config('request.jwt.claims', '', true); execute 'set local role anon'; end $f$;
create function pg_temp.as_pg() returns void language plpgsql as $f$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $f$;
create function pg_temp.raises(p_sql text) returns text language plpgsql as $f$
begin execute p_sql; return null;
exception when others then return sqlerrm; end $f$;
create function pg_temp.mk(p_org uuid, p_assignee uuid, p_by uuid, p_ref text default null) returns uuid language plpgsql as $f$
declare t uuid;
begin
  insert into public.tasks (org_id, assignee_id, assigned_by, title, ref_type, source) values (p_org, p_assignee, p_by, '__TEST_ task', p_ref, 'assigned') returning id into t;
  return t;
end $f$;
create function pg_temp.st(p_id uuid) returns text language sql as $f$ select status::text from public.tasks where id = p_id $f$;

do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_ops uuid; v_s uuid; v_s2 uuid; v_tp uuid; v_tp2 uuid; v_m2 uuid;
  t1 uuid; t2 uuid; t3 uuid; t4 uuid; t5 uuid; t6 uuid; t7 uuid; t8 uuid; t9 uuid; t10 uuid;
  s text; n int; r record; v_base text; v_now text;
begin
  insert into organizations (name) values ('__TEST_taskacc') returning id into v_org;
  insert into organizations (name) values ('__TEST_taskacc_other') returning id into v_org2;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_s := pg_temp.mkuser('sales_admin', v_org);
  v_s2 := pg_temp.mkuser('sales_admin', v_org);
  v_tp := pg_temp.mkuser('technician', v_org);
  v_tp2 := pg_temp.mkuser('technician', v_org);
  v_m2 := pg_temp.mkuser('master', v_org2);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp, true), (v_org, v_tp2, true);

  -- ---------- structure ----------
  perform pg_temp.chk('STRUCT old completion guard is gone; aa_guard_task_transitions fires before insert+update; not client-callable',
    to_regprocedure('public.guard_task_completion()') is null
    and exists (select 1 from pg_trigger t where t.tgrelid = 'public.tasks'::regclass and t.tgname = 'aa_guard_task_transitions' and (t.tgtype & 2) = 2 and (t.tgtype & 4) = 4 and (t.tgtype & 16) = 16)
    and not has_function_privilege('authenticated', 'public.guard_task_transitions()', 'execute')
    and not has_function_privilege('anon', 'public.guard_task_transitions()', 'execute'));
  perform pg_temp.chk('AC6 no client has DELETE on tasks and no delete policy remains',
    not has_table_privilege('authenticated', 'public.tasks', 'delete') and not has_table_privilege('anon', 'public.tasks', 'delete')
    and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tasks' and cmd in ('DELETE', 'ALL')));
  perform pg_temp.chk('STRUCT legacy rows: every done task has completed_at, every assigned task has assigned_at',
    not exists (select 1 from tasks where status = 'done' and completed_at is null)
    and not exists (select 1 from tasks where assignee_id is not null and assigned_at is null));
  perform pg_temp.chk('STRUCT task-proofs bucket is private and has no update/delete policy',
    exists (select 1 from storage.buckets where id = 'task-proofs' and not public)
    and not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'task_proofs%' and cmd in ('UPDATE', 'DELETE', 'ALL')));

  -- ---------- client insert: stamps and accountable partner are the database's ----------
  perform pg_temp.as_user(v_s);
  insert into tasks (org_id, assignee_id, assigned_by, title, started_at, verified_at)
    values (v_org, v_tp, v_s2, '__TEST_ client insert', now(), now()) returning id into t9;
  perform pg_temp.as_pg();
  select * into r from tasks where id = t9;
  perform pg_temp.chk('INSERT the creator becomes assigned_by; client started_at/verified_at ignored; assigned_at stamped',
    r.assigned_by = v_s and r.started_at is null and r.verified_at is null and r.assigned_at is not null, r.assigned_by::text);
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$insert into tasks (org_id, assignee_id, title, status, status_reason) values (%L, %L, 'x', 'cancelled', 'r')$q$, v_org, v_tp));
  perform pg_temp.as_pg();
  perform pg_temp.chk('INSERT a task cannot be created cancelled', s like '%cannot be created cancelled%', coalesce(s, 'no error'));

  -- ---------- AC1 Start ----------
  t1 := pg_temp.mk(v_org, v_tp, v_s);
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set started_at = now() where id = %L$q$, t1));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 only the assignee can press Start (assigner refused)', s like '%only the person this task is assigned to can start%', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set started_at = '2000-01-01' where id = %L$q$, t1));
  perform pg_temp.as_pg();
  select * into r from tasks where id = t1;
  perform pg_temp.chk('AC1 assignee Start -> In Progress (status open, started_at = now, not the client value), logged',
    s is null and r.status = 'open' and r.started_at > now() - interval '1 minute'
    and exists (select 1 from task_logs where task_id = t1 and kind = 'started' and created_by = v_tp), coalesce(s, 'ok'));

  -- ---------- AC2 Complete ----------
  t2 := pg_temp.mk(v_org, v_tp, v_s);
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set status = 'done' where id = %L$q$, t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 Complete without Start is refused', s like '%press Start%' and pg_temp.st(t2) = 'open', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set completed_at = '2000-01-01' where id = %L$q$, t1));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 a client cannot write completed_at directly', (select completed_at from tasks where id = t1) is null, coalesce(s, 'ok'));
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set status = 'done' where id = %L$q$, t1));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 the assigner cannot complete on the assignee''s behalf', s like '%only the person a task is assigned to%', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set status = 'done' where id = %L$q$, t1));
  perform pg_temp.as_pg();
  select * into r from tasks where id = t1;
  perform pg_temp.chk('AC2 assignee completes after Start: completed_at stamped, verification required, assigner notified',
    s is null and r.status = 'done' and r.completed_at > now() - interval '1 minute' and r.verification_required
    and exists (select 1 from notifications where user_id = v_s and type = 'task_completed' and ref_id = t1), coalesce(s, 'ok'));

  -- proof
  t3 := pg_temp.mk(v_org, v_tp, v_s);
  update tasks set proof_required = true where id = t3;
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set proof_required = false where id = %L$q$, t3));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 the assignee cannot switch off proof_required', s like '%deadline, priority or proof rule%', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_tp);
  perform pg_temp.raises(format($q$update tasks set started_at = now() where id = %L$q$, t3));
  s := pg_temp.raises(format($q$update tasks set status = 'done' where id = %L$q$, t3));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 proof-required task cannot complete without a proof file', s like '%upload a proof%', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_s2);
  s := pg_temp.raises(format($q$insert into storage.objects (bucket_id, name) values ('task-proofs', %L)$q$, v_org || '/' || t3 || '/x.jpg'));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 storage: a non-assignee cannot upload a proof to the task', s is not null, coalesce(s, 'no error'));
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$insert into storage.objects (bucket_id, name) values ('task-proofs', %L)$q$, v_org || '/' || t3 || '/a.jpg'));
  perform pg_temp.chk('AC2 storage: the assignee can upload a proof', s is null, coalesce(s, 'ok'));
  s := pg_temp.raises(format($q$update tasks set status = 'done' where id = %L$q$, t3));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 proof-required task completes once a proof exists', s is null and pg_temp.st(t3) = 'done', coalesce(s, 'ok'));

  -- ---------- AC3 Verify ----------
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set verified_at = now() where id = %L$q$, t1));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 the assignee cannot verify their own work', s like '%cannot verify your own%', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_ops);
  s := pg_temp.raises(format($q$update tasks set verified_at = now() where id = %L$q$, t1));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 operations cannot verify while the assigner is active', s like '%only the person who assigned this task can verify%', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set verified_at = now() where id = %L$q$, t1));
  perform pg_temp.as_pg();
  select * into r from tasks where id = t1;
  perform pg_temp.chk('AC3 the assigner verifies: verified_at/by stamped, logged',
    s is null and r.verified_by = v_s and r.verified_at is not null
    and exists (select 1 from task_logs where task_id = t1 and kind = 'verified'), coalesce(s, 'ok'));
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set verified_at = now() where id = %L$q$, t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 an open task cannot be verified', s like '%only a completed task can be verified%', coalesce(s, 'no error'));
  -- self-assigned: no verification
  perform pg_temp.as_user(v_tp);
  insert into tasks (org_id, assignee_id, title) values (v_org, v_tp, '__TEST_ self') returning id into t4;
  perform pg_temp.raises(format($q$update tasks set started_at = now() where id = %L$q$, t4));
  s := pg_temp.raises(format($q$update tasks set status = 'done' where id = %L$q$, t4));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 a self-assigned task completes with no verification needed and no notification',
    s is null and not (select verification_required from tasks where id = t4)
    and not exists (select 1 from notifications where ref_id = t4 and type = 'task_completed'), coalesce(s, 'ok'));
  -- inactive assigner: operations stand in
  t10 := pg_temp.mk(v_org, v_tp, v_s2);
  perform pg_temp.as_user(v_tp);
  perform pg_temp.raises(format($q$update tasks set started_at = now() where id = %L$q$, t10));
  perform pg_temp.raises(format($q$update tasks set status = 'done' where id = %L$q$, t10));
  perform pg_temp.as_pg();
  update profiles set is_active = false where id = v_s2;
  perform pg_temp.as_user(v_ops);
  s := pg_temp.raises(format($q$update tasks set verified_at = now() where id = %L$q$, t10));
  perform pg_temp.as_pg();
  update profiles set is_active = true where id = v_s2;
  perform pg_temp.chk('AC3 operations verify when the assigner is inactive', s is null and (select verified_by from tasks where id = t10) = v_ops, coalesce(s, 'ok'));

  -- ---------- AC4 Send back ----------
  t5 := pg_temp.mk(v_org, v_tp, v_s);
  perform pg_temp.as_user(v_tp);
  perform pg_temp.raises(format($q$update tasks set started_at = now() where id = %L$q$, t5));
  perform pg_temp.raises(format($q$update tasks set status = 'done' where id = %L$q$, t5));
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set status = 'open' where id = %L$q$, t5));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 send back needs a reason', s like '%reason for sending%', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set status = 'open', status_reason = 'photo missing' where id = %L$q$, t5));
  perform pg_temp.as_pg();
  select * into r from tasks where id = t5;
  perform pg_temp.chk('AC4 send back -> In Progress (started_at kept, completed_at cleared), reason logged, assignee notified',
    s is null and r.status = 'open' and r.started_at is not null and r.completed_at is null and not r.verification_required
    and exists (select 1 from task_logs where task_id = t5 and kind = 'status' and to_value = 'open' and note = 'photo missing')
    and exists (select 1 from notifications where user_id = v_tp and type = 'task_sent_back' and ref_id = t5), coalesce(s, 'ok'));
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set status = 'done' where id = %L$q$, t5));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 the assignee can complete again after a send back', s is null and pg_temp.st(t5) = 'done', coalesce(s, 'ok'));
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set status = 'open', status_reason = 'oops' where id = %L$q$, t1));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 the assignee cannot re-open a verified task', s like '%can send it back%', coalesce(s, 'no error'));

  -- ---------- AC5 Cancel ----------
  t6 := pg_temp.mk(v_org, v_tp, v_s);
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set status = 'cancelled', status_reason = 'no' where id = %L$q$, t6));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 the assignee cannot cancel', s like '%can cancel it%', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set status = 'cancelled', status_reason = '   ' where id = %L$q$, t6));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 a blank reason is refused', s is not null and pg_temp.st(t6) = 'open', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set status = 'cancelled', status_reason = 'bill already paid' where id = %L$q$, t6));
  perform pg_temp.as_pg();
  select * into r from tasks where id = t6;
  perform pg_temp.chk('AC5 assigner cancels with reason: who + when stamped, assignee notified',
    s is null and r.status = 'cancelled' and r.cancelled_by = v_s and r.cancelled_at is not null and r.status_reason = 'bill already paid'
    and exists (select 1 from notifications where user_id = v_tp and type = 'task_cancelled' and ref_id = t6), coalesce(s, 'ok'));
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set title = 'changed' where id = %L$q$, t6));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 a cancelled task is read-only', s like '%cancelled task cannot be changed%', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set status = 'cancelled', status_reason = 'x' where id = %L$q$, t5));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 a completed task cannot be cancelled', s like '%send it back instead%', coalesce(s, 'no error'));
  t7 := pg_temp.mk(v_org, v_tp, v_s);
  perform pg_temp.as_user(v_ops);
  s := pg_temp.raises(format($q$update tasks set status = 'cancelled', status_reason = 'duplicate' where id = %L$q$, t7));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 operations can cancel', s is null and pg_temp.st(t7) = 'cancelled', coalesce(s, 'ok'));

  -- ---------- AC6 no delete ----------
  perform pg_temp.as_user(v_master);
  s := pg_temp.raises(format($q$delete from tasks where id = %L$q$, t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC6 even a master cannot delete a task', s is not null and exists (select 1 from tasks where id = t2), coalesce(s, 'no error'));

  -- ---------- reassignment ----------
  t8 := pg_temp.mk(v_org, v_tp, v_s);
  perform pg_temp.as_user(v_tp);
  perform pg_temp.raises(format($q$update tasks set started_at = now() where id = %L$q$, t8));
  perform pg_temp.as_user(v_ops);
  s := pg_temp.raises(format($q$update tasks set assignee_id = %L where id = %L$q$, v_tp2, t8));
  perform pg_temp.as_pg();
  select * into r from tasks where id = t8;
  perform pg_temp.chk('REASSIGN the reassigner becomes accountable; back to Assigned (started_at cleared)',
    s is null and r.assignee_id = v_tp2 and r.assigned_by = v_ops and r.started_at is null and r.assigned_at > now() - interval '1 minute', coalesce(s, 'ok'));
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set assignee_id = %L where id = %L$q$, v_tp2, t5));
  perform pg_temp.as_pg();
  perform pg_temp.chk('REASSIGN a completed task cannot be reassigned', s like '%completed task cannot be reassigned%', coalesce(s, 'no error'));

  -- ---------- regressions kept from 20261101100000 ----------
  t2 := pg_temp.mk(v_org, v_tp, v_s);
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set title = 'edited', description = 'd' where id = %L$q$, t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('REGRESSION a non-ops assignee can still edit title and description', s is null, coalesce(s, 'ok'));
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set due_date = current_date + 3 where id = %L$q$, t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('LOCK the assignee of a delegated task cannot move its deadline', s like '%deadline, priority or proof rule%', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set priority = 'normal', due_at = now() + interval '9 days' where id = %L$q$, t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('LOCK the assignee of a delegated task cannot change priority or due time', s like '%deadline, priority or proof rule%', coalesce(s, 'no error'));
  perform pg_temp.as_user(v_s);
  s := pg_temp.raises(format($q$update tasks set priority = 'urgent', due_date = current_date + 3 where id = %L$q$, t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('LOCK the assigner can change deadline and priority', s is null, coalesce(s, 'ok'));
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$update tasks set priority = 'urgent', due_date = current_date + 5 where id = %L$q$, t4));
  perform pg_temp.as_pg();
  perform pg_temp.chk('LOCK a self-assigned task''s deadline and priority stay editable by its owner (even when completed)', s is null, coalesce(s, 'ok'));
  t2 := pg_temp.mk(v_org, v_tp, v_s, 'purchase_order');
  perform pg_temp.as_user(v_tp);
  perform pg_temp.raises(format($q$update tasks set started_at = now() where id = %L$q$, t2));
  s := pg_temp.raises(format($q$update tasks set status = 'done' where id = %L$q$, t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('REGRESSION a purchase-order task still needs a master to finish', s like '%only a master%', coalesce(s, 'no error'));

  -- ---------- system paths (service role / definer jobs) ----------
  t2 := pg_temp.mk(v_org, v_tp, v_s);
  update tasks set status = 'done' where id = t2 and status = 'open';
  select * into r from tasks where id = t2;
  perform pg_temp.chk('SYSTEM closer finishes an un-started task: allowed, completed_at stamped, no verification asked',
    r.status = 'done' and r.completed_at is not null and not r.verification_required);
  update tasks set is_recurring = true, due_date = current_date where id = t8;
  s := pg_temp.raises(format($q$select public.advance_recurring_tasks(%L)$q$, v_org));
  perform pg_temp.chk('SYSTEM recurring successor is created with assigned_at stamped',
    s is null and exists (select 1 from tasks where ref_type = 'recurring_task_series' and ref_id = t8 and assigned_at is not null), coalesce(s, 'ok'));

  -- ---------- org scope ----------
  perform pg_temp.as_user(v_m2);
  select count(*) into n from tasks where org_id = v_org;
  perform pg_temp.as_pg();
  perform pg_temp.chk('another organisation''s master sees none of these tasks', n = 0, n::text);

  begin
    v_base := current_setting('gv.baseline', true);
    v_now := pg_temp.gv_fingerprint();
    perform pg_temp.chk('the REAL organisations are unchanged (fingerprint equals the pre-migration baseline)',
      v_base is not null and v_base = v_now, coalesce(left(v_base, 40), 'no baseline') || ' / ' || coalesce(left(v_now, 40), '-'));
  exception when undefined_function then
    perform pg_temp.chk('real-data fingerprint skipped: not run through the wrapper (no baseline)', true);
  end;

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
