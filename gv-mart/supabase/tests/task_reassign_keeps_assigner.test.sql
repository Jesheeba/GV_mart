-- DB tests for 20270125130000_task_reassign_keeps_assigner (build-docs/features/audit-task-accountability-gaps.md AC1-AC6).
-- Rehearsal only (migration + this file, one request, ends in RAISE, rolls back). Throwaway __TEST_ organisation.
create temp table res (n serial, line text);
grant all on res to public;
grant usage on sequence res_n_seq to public;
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
create function pg_temp.as_pg() returns void language plpgsql as $f$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $f$;
create function pg_temp.raises(p_sql text) returns text language plpgsql as $f$
begin execute p_sql; return null;
exception when others then return sqlerrm; end $f$;

do $t$
declare
  v_org uuid; v_m uuid; v_s uuid; v_a uuid; v_b uuid; v_ops uuid; t1 uuid; t2 uuid; t3 uuid; e text; r record;
begin
  insert into organizations (name) values ('__TEST_taskd1') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_m := pg_temp.mkuser('sales_admin', v_org);      -- assigner (not ops, so ops rules never mask the result)
  v_s := pg_temp.mkuser('sales_admin', v_org);      -- a colleague who could otherwise be roped in to verify
  v_a := pg_temp.mkuser('technician', v_org);       -- assignee
  v_b := pg_temp.mkuser('technician', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_a, true), (v_org, v_b, true);

  perform pg_temp.as_user(v_m);
  insert into tasks (org_id, assignee_id, title) values (v_org, v_a, '__TEST_ d1 task') returning id into t1;
  insert into tasks (org_id, assignee_id, title, due_date) values (v_org, v_a, '__TEST_ lock task', current_date + 3) returning id into t2;
  insert into tasks (org_id, assignee_id, title) values (v_org, v_b, '__TEST_ ops reassign') returning id into t3;
  perform pg_temp.as_pg();

  -- AC1 the assignee hands the task to B (hand_off_task): the original assigner stays accountable
  perform pg_temp.as_user(v_s);
  e := pg_temp.raises(format('select public.hand_off_task(%L, %L)', t1, v_b));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 only the current assignee can hand a task on', e like '%only the person this task is assigned to%', coalesce(e, 'no error'));
  perform pg_temp.as_user(v_a);
  e := pg_temp.raises(format('select public.hand_off_task(%L, %L)', t1, v_a));
  perform pg_temp.chk('AC1 hand-off to yourself is refused', e like '%choose someone else%', coalesce(e, 'no error'));
  perform pg_temp.as_pg();
  update profiles set is_active = false where id = v_s;
  perform pg_temp.as_user(v_a);
  e := pg_temp.raises(format('select public.hand_off_task(%L, %L)', t1, v_s));
  perform pg_temp.as_pg();
  update profiles set is_active = true where id = v_s;
  perform pg_temp.chk('AC1 hand-off to an inactive person is refused', e like '%cannot be assigned tasks%', coalesce(e, 'no error'));
  perform pg_temp.as_user(v_a);
  perform public.hand_off_task(t1, v_b);
  perform pg_temp.as_pg();
  select * into r from tasks where id = t1;
  perform pg_temp.chk('AC1 assignee hands on: assigned_by stays the original assigner', r.assigned_by = v_m and r.assignee_id = v_b and r.assigned_at is not null);
  perform pg_temp.chk('AC1 the hand-off is logged with the real actor',
    exists (select 1 from task_logs l where l.task_id = t1 and l.kind = 'reassigned' and l.created_by = v_a and l.to_user = v_b));
  -- defence in depth: a direct client UPDATE by an assignee who is not ops also keeps the assigner (trigger), if RLS allows it
  perform pg_temp.as_user(v_b);
  e := pg_temp.raises(format('update tasks set assignee_id = %L where id = %L', v_a, t1));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 direct reassign by the assignee never makes them the assigner', (select assigned_by = v_m from tasks where id = t1), coalesce(e, 'updated'));
  if (select assignee_id from tasks where id = t1) = v_a then
    perform pg_temp.as_user(v_a);
    perform public.hand_off_task(t1, v_b);
    perform pg_temp.as_pg();
  end if;

  -- AC2 the old assignee cannot now cancel it (they never became its assigner)
  perform pg_temp.as_user(v_a);
  e := pg_temp.raises(format('update tasks set status = %L, status_reason = %L where id = %L', 'cancelled', 'not needed', t1));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 old assignee cannot cancel after handing it on', e is not null or (select status from tasks where id = t1) <> 'cancelled', coalesce(e, 'no error'));

  -- AC3 B finishes; only the original assigner verifies (not a colleague)
  perform pg_temp.as_user(v_b);
  update tasks set started_at = now() where id = t1;
  update tasks set status = 'done' where id = t1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 finished task needs verification by the original assigner', (select verification_required and assigned_by = v_m from tasks where id = t1));
  perform pg_temp.as_user(v_s);
  e := pg_temp.raises(format('update tasks set verified_at = now() where id = %L', t1));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 a colleague cannot verify', (select verified_at is null from tasks where id = t1), coalesce(e, 'no error'));
  perform pg_temp.as_user(v_m);
  update tasks set verified_at = now() where id = t1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 the original assigner verifies', (select verified_by = v_m from tasks where id = t1));

  -- AC4 the 2026-11-30 rule still holds when someone other than the assignee reassigns: they become accountable
  perform pg_temp.as_user(v_ops);
  update tasks set assignee_id = v_a where id = t3;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 operations reassign: operations become the assigner', (select assigned_by = v_ops from tasks where id = t3));

  -- AC5 a completed task's deadline is locked; sending it back still works
  perform pg_temp.as_user(v_a);
  update tasks set started_at = now() where id = t2;
  update tasks set status = 'done' where id = t2;
  perform pg_temp.as_pg();
  perform pg_temp.as_user(v_m);
  e := pg_temp.raises(format('update tasks set due_date = current_date - 10 where id = %L', t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 assigner cannot move the deadline of a completed task', e like '%deadline of a completed task%', coalesce(e, 'no error'));
  perform pg_temp.as_user(v_m);
  e := pg_temp.raises(format('update tasks set status = %L, status_reason = %L, due_date = current_date + 7 where id = %L', 'open', 'redo it', t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 send back with a new deadline is still allowed', e is null and (select status::text from tasks where id = t2) = 'open', coalesce(e, ''));

  -- AC6 a verified task's title/description are locked
  perform pg_temp.as_user(v_m);
  e := pg_temp.raises(format('update tasks set title = %L where id = %L', '__TEST_ rewritten', t1));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC6 a verified task cannot be edited', e like '%verified task cannot be edited%', coalesce(e, 'no error'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
