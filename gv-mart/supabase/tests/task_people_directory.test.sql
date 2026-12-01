-- DB tests for 20270112100000_task_people_directory (task-assign-everyone). NOT RUN unless the owner names it. Run only through the approved
-- rehearsal wrapper (migration then this file, one request, ends in an unconditional RAISE so nothing is kept). Throwaway __TEST_ organisations only.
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

do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_ops uuid; v_sales uuid; v_tp uuid; v_tp2 uuid; v_tp_off uuid; v_tp_off2 uuid; v_cust uuid; v_m2 uuid;
  v_task uuid; s text; n int; ids uuid[];
begin
  insert into organizations (name) values ('__TEST_taskpeople') returning id into v_org;
  insert into organizations (name) values ('__TEST_taskpeople_other') returning id into v_org2;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_tp := pg_temp.mkuser('technician', v_org);
  v_tp2 := pg_temp.mkuser('technician', v_org);
  v_tp_off := pg_temp.mkuser('technician', v_org);
  v_tp_off2 := pg_temp.mkuser('technician', v_org);
  v_cust := pg_temp.mkuser('customer', v_org);
  v_m2 := pg_temp.mkuser('master', v_org2);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp, true), (v_org, v_tp2, true), (v_org, v_tp_off, true);
  update profiles set is_active = false where id = v_tp_off;  -- login deactivated (profiles.is_active)
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp_off2, false);  -- switched off on the Technicians screen only

  -- ---------- structure / grants ----------
  perform pg_temp.chk('list_task_people exists, is security definer, executable by authenticated, NOT by anon or public',
    to_regprocedure('public.list_task_people()') is not null
    and (select prosecdef from pg_proc where oid = 'public.list_task_people()'::regprocedure)
    and has_function_privilege('authenticated', 'public.list_task_people()', 'execute')
    and not has_function_privilege('anon', 'public.list_task_people()', 'execute'));

  -- ---------- AC: a technician sees every internal person of their org (the reported bug) ----------
  perform pg_temp.as_user(v_tp);
  select array_agg(id) into ids from public.list_task_people();
  perform pg_temp.as_pg();
  perform pg_temp.chk('technician: sees master, ops, sales, the other technician and themself',
    ids @> array[v_master, v_ops, v_sales, v_tp, v_tp2]);
  perform pg_temp.chk('technician: deactivated person is listed (for names) with is_active = false',
    v_tp_off = any(ids) and not (select is_active from profiles where id = v_tp_off));
  perform pg_temp.as_user(v_tp);
  select count(*) into n from public.list_task_people() where id = v_tp_off2 and not is_active;
  perform pg_temp.as_user(v_tp);
  select count(*) + n into n from public.list_task_people() where id = v_tp and is_active;
  perform pg_temp.as_pg();
  perform pg_temp.chk('technician switched off on the Technicians screen only is listed as NOT active (not pickable); an active one is active', n = 2, n::text);
  perform pg_temp.chk('technician: customers are never listed', not (v_cust = any(ids)));
  perform pg_temp.chk('technician: another organisation''s people are never listed', not (v_m2 = any(ids)));

  -- the existing profiles RLS is NOT widened: a technician still cannot read other profiles rows directly
  perform pg_temp.as_user(v_tp);
  select count(*) into n from profiles where id in (v_master, v_tp2);
  perform pg_temp.as_pg();
  perform pg_temp.chk('technician: direct profiles read of others is still blocked (no privacy widening)', n = 0, n::text);

  -- ---------- every staff role gets the same list ----------
  perform pg_temp.as_user(v_sales);
  select count(*) into n from public.list_task_people() where id in (v_master, v_ops, v_tp, v_tp2);
  perform pg_temp.as_pg();
  perform pg_temp.chk('sales_admin: sees master, ops and both technicians', n = 4, n::text);
  perform pg_temp.as_user(v_master);
  select count(*) into n from public.list_task_people() where id in (v_ops, v_sales, v_tp, v_tp2);
  perform pg_temp.as_pg();
  perform pg_temp.chk('master: sees everyone (no regression)', n = 4, n::text);

  -- ---------- edge: who gets nothing ----------
  perform pg_temp.as_user(v_cust);
  select count(*) into n from public.list_task_people();
  perform pg_temp.as_pg();
  perform pg_temp.chk('customer: gets no rows', n = 0, n::text);
  perform pg_temp.as_user(v_tp_off);
  select count(*) into n from public.list_task_people();
  perform pg_temp.as_pg();
  perform pg_temp.chk('deactivated technician (login off): gets no rows', n = 0, n::text);
  perform pg_temp.as_user(v_tp_off2);
  select count(*) into n from public.list_task_people();
  perform pg_temp.as_pg();
  perform pg_temp.chk('deactivated technician (Technicians screen off): gets no rows', n = 0, n::text);

  -- ---------- the flow end to end: technician assigns to the master and to another technician ----------
  perform pg_temp.as_user(v_tp);
  s := pg_temp.raises(format($q$insert into tasks (org_id, assignee_id, assigned_by, title, source) values (%L, %L, %L, '__TEST_ tech->master', 'assigned')$q$, v_org, v_master, v_tp));
  perform pg_temp.chk('technician can assign a task to the master', s is null, coalesce(s, 'ok'));
  s := pg_temp.raises(format($q$insert into tasks (org_id, assignee_id, assigned_by, title, source) values (%L, %L, %L, '__TEST_ tech->tech', 'assigned')$q$, v_org, v_tp2, v_tp));
  perform pg_temp.chk('technician can assign a task to another technician', s is null, coalesce(s, 'ok'));
  select count(*) into n from tasks where org_id = v_org and assigned_by = v_tp;
  perform pg_temp.chk('technician sees both tasks they assigned', n = 2, n::text);
  select id into v_task from tasks where org_id = v_org and assignee_id = v_tp2 and assigned_by = v_tp;
  s := pg_temp.raises(format($q$update tasks set priority = 'urgent' where id = %L$q$, v_task));
  perform pg_temp.chk('technician (as assigner) can still edit the task they handed out', s is null, coalesce(s, 'ok'));
  perform pg_temp.as_pg();
  select count(*) into n from notifications where user_id = v_master and type = 'task_assigned' and body like '__TEST_ tech->master%';
  perform pg_temp.chk('master is notified of the task the technician assigned', n = 1, n::text);
  select count(*) into n from notifications where user_id = v_tp2 and type = 'task_assigned' and body like '__TEST_ tech->tech%';
  perform pg_temp.chk('the other technician is notified too', n = 1, n::text);
  perform pg_temp.as_user(v_tp2);
  select count(*) into n from tasks where id = v_task;
  perform pg_temp.as_pg();
  perform pg_temp.chk('the assignee technician sees the task assigned to them', n = 1, n::text);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
