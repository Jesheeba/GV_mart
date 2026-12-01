-- DB tests for 20270125150000_attendance_time_guard (build-docs/features/audit-attendance-integrity.md AC1-AC8).
-- Rehearsal only (migration + this file, one request, ends in RAISE, rolls back). Throwaway __TEST_ organisation.
-- Uses "now" in IST: run it away from midnight IST (the 30-minute-old check-in must fall on the same IST day).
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
  v_org uuid; v_tp1 uuid; v_tp2 uuid; v_tp3 uuid; v_ops uuid; v_t1 uuid; v_t2 uuid; v_t3 uuid; v_today date := (now() at time zone 'Asia/Kolkata')::date;
  e text; r record; n int;
begin
  insert into organizations (name) values ('__TEST_attguard') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_tp1 := pg_temp.mkuser('technician', v_org);
  v_tp2 := pg_temp.mkuser('technician', v_org);
  v_tp3 := pg_temp.mkuser('technician', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp1, true) returning id into v_t1;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp2, true) returning id into v_t2;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp3, true) returning id into v_t3;

  -- AC1 an online check-in (phone time = now) is accepted, not flagged, status computed as before
  perform pg_temp.as_user(v_tp1);
  insert into attendance (org_id, technician_id, date, check_in_at) values (v_org, v_t1, v_today, now());
  perform pg_temp.as_pg();
  select * into r from attendance where technician_id = v_t1;
  perform pg_temp.chk('AC1 online check-in accepted, not flagged, status computed', not r.time_flagged and r.status is not null, coalesce(r.status, 'no status'));

  -- AC2 an offline check-in synced 30 min later is accepted but flagged, and the masters are told
  perform pg_temp.as_user(v_tp2);
  insert into attendance (org_id, technician_id, date, check_in_at) values (v_org, v_t2, v_today, now() - interval '30 minutes');
  perform pg_temp.as_pg();
  select * into r from attendance where technician_id = v_t2;
  perform pg_temp.chk('AC2 offline check-in 30 min old: accepted and flagged with a reason', r.time_flagged and r.time_flag_reason like '%check-in 30 min%', coalesce(r.time_flag_reason, 'no reason'));
  select count(*) into n from notifications where org_id = v_org and role = 'master' and type = 'attendance_time_flag' and ref_id = r.id;
  perform pg_temp.chk('AC2 one master notification for the flagged row', n = 1, n::text);

  -- AC3 impossible times are refused
  perform pg_temp.as_user(v_tp3);
  e := pg_temp.raises(format('insert into attendance (org_id, technician_id, date, check_in_at) values (%L, %L, %L, now() + interval %L)', v_org, v_t3, v_today, '1 hour'));
  perform pg_temp.chk('AC3 a future check-in is refused', e like '%in the future%', coalesce(e, 'no error'));
  e := pg_temp.raises(format('insert into attendance (org_id, technician_id, date, check_in_at) values (%L, %L, %L, now() - interval %L)', v_org, v_t3, v_today - 1, '13 hours'));
  perform pg_temp.chk('AC3 a check-in more than 12 h old is refused', e like '%more than 12 hours old%', coalesce(e, 'no error'));
  -- a phone clock 5 min fast is normal: accepted, not refused (rolled back by the savepoint in raises())
  e := pg_temp.raises(format('insert into attendance (org_id, technician_id, date, check_in_at) values (%L, %L, %L, now() + interval %L) returning 1/0', v_org, v_t3, v_today, '5 minutes'));
  perform pg_temp.chk('AC3 a phone clock 5 min fast is accepted (insert got past the guard)', e like '%division by zero%', coalesce(e, 'no error'));
  e := pg_temp.raises(format('insert into attendance (org_id, technician_id, date, check_in_at) values (%L, %L, %L, now())', v_org, v_t3, v_today - 1));
  perform pg_temp.chk('AC3 a check-in on another day than the record is refused', e like '%not on the attendance day%', coalesce(e, 'no error'));
  perform pg_temp.as_pg();

  -- AC4 a technician cannot delete their (late) attendance
  perform pg_temp.as_user(v_tp2);
  delete from attendance where technician_id = v_t2;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 technician delete removes nothing', exists (select 1 from attendance where technician_id = v_t2));

  -- AC5 a technician cannot clear the flag, or move the record to another day
  perform pg_temp.as_user(v_tp2);
  update attendance set time_flagged = false, time_flag_reason = null where technician_id = v_t2;
  e := pg_temp.raises(format('update attendance set date = %L where technician_id = %L', v_today - 1, v_t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 the flag survives a technician update', (select time_flagged from attendance where technician_id = v_t2));
  perform pg_temp.chk('AC5 the day of a record cannot be changed by the technician', e like '%cannot be changed%', coalesce(e, 'no error'));

  -- AC6 normal checkout (now) is accepted and does not flag
  perform pg_temp.as_user(v_tp1);
  update attendance set check_out_at = now() where technician_id = v_t1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC6 checkout now accepted, still not flagged', (select check_out_at is not null and not time_flagged from attendance where technician_id = v_t1));

  -- AC7 operations can still correct a record freely (e.g. a time two days back), and can clear a flag
  perform pg_temp.as_user(v_ops);
  e := pg_temp.raises(format('update attendance set check_in_at = now() - interval %L, time_flagged = false where technician_id = %L', '2 days', v_t2));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC7 operations correct times without the technician limits and can clear the flag',
    e is null and (select not time_flagged from attendance where technician_id = v_t2), coalesce(e, ''));

  -- AC8 structure: no DELETE path for technicians, guard not client-callable
  perform pg_temp.chk('AC8 no technician policy allows DELETE',
    not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'attendance' and policyname like '%own_technician%' and cmd in ('DELETE', 'ALL')));
  perform pg_temp.chk('AC8 guard function is not client-callable',
    not has_function_privilege('authenticated', 'public._guard_attendance_times()', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
