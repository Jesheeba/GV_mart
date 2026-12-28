-- DB tests for 20270329100000_amc_automation (build-docs/features/amc-automation.md AC1-AC10). Needs the rehearsal prelude. Ends in RAISE.
-- _amc_daily_run takes the day, so weeks are played day by day from a fixed Monday far enough ahead.
create function pg_temp.commit_now() returns void language plpgsql as $f$
begin set constraints all immediate; set constraints all deferred; end $f$;
create function pg_temp.try(p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare e text := 'no error';
begin
  perform pg_temp.as_user(p_uid);
  begin execute p_sql; exception when others then e := sqlerrm; end;
  perform pg_temp.as_pg(); return e;
end $f$;
create function pg_temp.amc(p_org uuid, p_cust uuid, p_prod uuid, p_plan uuid, p_end date) returns uuid language plpgsql as $f$
declare v uuid;
begin
  insert into amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date, status) values (p_org, p_cust, p_prod, p_plan, p_end - 365, p_end, 'active') returning id into v;
  return v;
end $f$;

do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_ops uuid; s1 uuid; s2 uuid; s3 uuid; s4 uuid; v_brand uuid; v_model uuid; v_ro uuid; v_plan uuid; c uuid[] := '{}'; k uuid[] := '{}'; x uuid; v uuid; w uuid;
  j jsonb; e text; n int; n2 int; t record; i int; a uuid;
  mon date := date_trunc('week', (now() at time zone 'Asia/Kolkata')::date)::date + 28; v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  insert into organizations (name) values ('__TEST_auto') returning id into v_org;
  insert into organizations (name) values ('__TEST_auto other') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org); v_ops := pg_temp.mkuser('operation_admin', v_org);
  s1 := pg_temp.mkuser('sales_admin', v_org); s2 := pg_temp.mkuser('sales_admin', v_org); s3 := pg_temp.mkuser('sales_admin', v_org); s4 := pg_temp.mkuser('sales_admin', v_org);
  update profiles set receives_new_leads = false where id = s3; update profiles set is_test = true where id = s4;
  for i in 1..14 loop
    insert into customers (org_id, name, mobile, is_test) values (v_org, '__TEST_ a' || i, '55504000' || lpad(i::text, 2, '0'), i = 14) returning id into x; c := c || x;
  end loop;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price, warranty_months) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000, 12) returning id into v_ro;
  -- a plan without visits: the renewal part is tested without service calls in between
  insert into amc_plans (org_id, name, years, price, price_per_year, visits_per_year) values (v_org, '__TEST_ Plain', 1, 1000, 1000, 4) returning id into v_plan;

  -- ---------- renewal calls ----------
  for i in 1..6 loop k := k || pg_temp.amc(v_org, c[i], v_ro, v_plan, mon + 7 + (i - 1)); end loop;  -- 7 days before = Monday to Saturday
  k := k || pg_temp.amc(v_org, c[7], v_ro, v_plan, mon + 13);   -- 7 days before = Sunday
  k := k || pg_temp.amc(v_org, c[8], v_ro, v_plan, mon + 14);   -- next Monday: next week's list
  k := k || pg_temp.amc(v_org, c[9], v_ro, v_plan, mon - 31);   -- expired long ago
  k := k || pg_temp.amc(v_org, c[14], v_ro, v_plan, mon + 8);   -- test customer
  perform pg_temp.commit_now();
  delete from service_commitments where org_id = v_org;         -- the visits of these AMCs are tested below
  select count(*) into n from lead_rotation where org_id = v_org;
  j := public._amc_daily_run(v_org, mon);
  perform pg_temp.chk('AC2 Monday makes the week''s calls, Monday to Sunday, each on its own day',
    (j ->> 'renewal')::int = 7 and j ->> 'error' is null and (select array_agg(due_date order by due_date) from tasks where org_id = v_org and ref_type = 'amc_renewal') = array[mon, mon + 1, mon + 2, mon + 3, mon + 4, mon + 5, mon + 7], j::text);
  perform pg_temp.chk('AC2 next week, long expired and test customers get none', not exists (select 1 from tasks where ref_id in (k[8], k[9], k[10])));
  perform pg_temp.chk('AC9 7 calls, 2 sales persons: 4 and 3; paused and test accounts none',
    (select array_agg(z order by z) from (select count(*) z from tasks where org_id = v_org and assignee_id in (s1, s2) group by assignee_id) y) = '{3,4}' and not exists (select 1 from tasks where assignee_id in (s3, s4)));
  perform pg_temp.chk('AC9 the lead rotation is not touched', (select count(*) from lead_rotation where org_id = v_org) = n);
  perform pg_temp.chk('AC10 one message per person, not one per call', (select count(*) = 2 from notifications where org_id = v_org and type = 'amc_calls_assigned') and not exists (select 1 from notifications where org_id = v_org and type = 'task_assigned'));
  select count(*) into n from tasks where org_id = v_org; select count(*) into n2 from notifications where org_id = v_org;
  j := public._amc_daily_run(v_org, mon); perform public._amc_daily_run(v_org, mon);
  perform pg_temp.chk('AC3 running it again creates nothing', (select count(*) from tasks where org_id = v_org) = n and (select count(*) from notifications where org_id = v_org) = n2 and (j ->> 'renewal')::int = 0, j::text);
  perform pg_temp.chk('AC3 the unique index refuses a second task', (select count(*) = count(distinct ref_id) from tasks where org_id = v_org));

  -- ---------- carry-over ----------
  select * into t from tasks where ref_id = k[1];
  j := public._amc_daily_run(v_org, mon + 1); select due_date, original_due_date, agreed_due_date, rolled_count, assignee_id, escalated_at into t from tasks where ref_id = k[1];
  perform pg_temp.chk('AC8 E1 Monday''s call is on Tuesday''s list; first date and agreed date stay', t.due_date = mon + 1 and t.original_due_date = mon and t.agreed_due_date = mon and t.rolled_count = 1 and t.escalated_at is null, row_to_json(t)::text);
  perform public._amc_daily_run(v_org, mon + 1);
  perform pg_temp.chk('AC8 E2 a second run moves nothing', (select rolled_count = 1 and due_date = mon + 1 from tasks where ref_id = k[1]));
  perform pg_temp.chk('E9 the history has one line for the move', (select count(*) = 1 from task_logs l join tasks z on z.id = l.task_id where z.ref_id = k[1] and l.kind = 'due_moved'));
  j := public._amc_daily_run(v_org, mon + 2);
  perform pg_temp.chk('AC5 two days late: the operations manager is told once, although it was moved', (j ->> 'late')::int = 1 and (select count(*) = 1 from notifications where org_id = v_org and type = 'amc_call_late' and role = 'operation_admin' and ref_id = (select id from tasks where ref_id = k[1])), j::text);
  j := public._amc_daily_run(v_org, mon + 2); perform pg_temp.chk('AC5 not again on the same day', (j ->> 'late')::int = 0);
  perform public._amc_daily_run(v_org, mon + 5);  -- Thursday and Friday missed
  perform pg_temp.chk('E5 job down for days: straight to today, all days counted', (select due_date = mon + 5 and rolled_count = 5 from tasks where ref_id = k[1]) and (select due_date = mon + 5 and rolled_count = 4 from tasks where ref_id = k[2]));
  perform public._amc_daily_run(v_org, mon + 6);
  perform pg_temp.chk('E3 Saturday''s call moves to Monday, one day counted', (select due_date = mon + 7 and rolled_count = 1 from tasks where ref_id = k[6]));
  perform pg_temp.chk('E6 a call in the future does not move', (select due_date = mon + 7 and rolled_count = 0 from tasks where ref_id = k[7]));
  insert into tasks (org_id, title, assignee_id, due_date) values (v_org, '__TEST_ plain', v_ops, mon) returning id into x;
  perform public._amc_daily_run(v_org, mon + 7);
  perform pg_temp.chk('E7 other tasks do not move', (select due_date = mon and rolled_count = 0 and agreed_due_date is null from tasks where id = x));
  perform pg_temp.chk('AC2 a new week brings the next call', exists (select 1 from tasks where ref_id = k[8] and due_date = mon + 7));

  -- a new agreed date starts the count again; handing on does not
  update tasks set due_date = v_today, agreed_due_date = v_today - 3, escalated_at = now() where ref_id = k[2];
  e := pg_temp.try(v_ops, format('select public.log_amc_renewal_followup(%L, ''give_to'', ''x'', p_assignee_id => %L)', k[2], case when (select assignee_id from tasks where ref_id = k[2]) = s1 then s2 else s1 end));
  perform pg_temp.chk('E8 giving a late call to someone else keeps it late', e = 'no error' and (select agreed_due_date = v_today - 3 and escalated_at is not null from tasks where ref_id = k[2]), e);
  e := pg_temp.try(v_ops, format('select public.log_amc_renewal_followup(%L, ''move_day'', ''x'', %L)', k[2], mon + 8));
  perform pg_temp.chk('E11 a new agreed date is no longer late', e = 'no error' and (select agreed_due_date = mon + 8 and escalated_at is null from tasks where ref_id = k[2]), e);
  j := public._amc_daily_run(v_org, mon + 10);
  perform pg_temp.chk('AC5 and if that is missed too, it is reported again', (select escalated_at is not null from tasks where ref_id = k[2]));
  perform pg_temp.chk('G nobody can change the agreed date', pg_temp.try(v_ops, format('update tasks set agreed_due_date = %L where ref_id = %L', mon + 90, k[3])) = 'no error' and (select agreed_due_date < mon + 90 from tasks where ref_id = k[3]));

  -- ---------- service calls ----------
  update tasks set status = 'done' where org_id = v_org and ref_type = 'amc_renewal';
  mon := mon + 35;
  insert into amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date, status) values (v_org, c[11], v_ro, v_plan, mon + 1, mon + 366, 'active') returning id into x;
  insert into warranties (org_id, customer_id, product_id, start_date, expiry_date) values (v_org, c[12], v_ro, mon - 91, mon + 274) returning id into w;
  insert into amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date, status) values (v_org, c[14], v_ro, v_plan, mon + 1, mon + 366, 'active');
  perform pg_temp.commit_now();
  select id into v from service_commitments where contract_id = x and visit_no = 1;
  update service_commitments set current_due_date = mon + 1 where warranty_id = w and visit_no = 1;
  update service_commitments set current_due_date = mon + 7 where warranty_id = w and visit_no = 2;
  j := public._amc_daily_run(v_org, mon);
  perform pg_temp.chk('S1 one call per AMC and warranty visit of this week, on its own date', (j ->> 'service')::int = 2 and j ->> 'error' is null
    and (select due_date = mon + 1 and title like 'AMC service%' from tasks where ref_id = v) and exists (select 1 from tasks t2 join service_commitments s on s.id = t2.ref_id where s.warranty_id = w and t2.title like 'Warranty service%'), j::text);
  j := public._amc_daily_run(v_org, mon + 4);
  perform pg_temp.chk('S2 a Monday visit has its call from Friday (3 days before)', (j ->> 'service')::int = 1, j::text);
  perform pg_temp.chk('E10 an unfinished service call moves, the visit''s date does not', (select due_date = mon + 4 and agreed_due_date = mon + 1 from tasks where ref_id = v) and (select current_due_date = mon + 1 from service_commitments where id = v));
  update service_commitments set current_due_date = mon + 9 where id = v;
  perform pg_temp.chk('AC6 the visit gets a new date: the same call follows it', (select due_date = mon + 9 and agreed_due_date = mon + 9 and status = 'open' and original_due_date = mon + 1 from tasks where ref_id = v));
  update service_commitments set status = 'completed', actual_service_date = mon, completed_at = now() where id = v;
  perform pg_temp.chk('AC6 visit done: the call closes', (select status = 'done' from tasks where ref_id = v));
  update service_commitments set status = 'pending', actual_service_date = null, completed_at = null where id = v;
  perform pg_temp.chk('AC6 job opened again: the call opens again', (select status = 'open' from tasks where ref_id = v));
  update service_commitments set status = 'cancelled', cancelled_at = now(), cancel_reason = 'not wanted' where id = v;
  perform pg_temp.chk('AC6 visit cancelled: the call is cancelled with that reason', (select status = 'cancelled' and status_reason = 'not wanted' from tasks where ref_id = v));
  j := public._amc_daily_run(v_org, mon + 4); perform pg_temp.chk('AC6 a cancelled visit gets no new call', (select count(*) = 1 from tasks where ref_id = v) and (select status = 'cancelled' from tasks where ref_id = v));
  select id into v from tasks where org_id = v_org and ref_type = 'service_visit' and status = 'open' limit 1;
  perform pg_temp.chk('AC6 a service call cannot be finished or moved by hand', pg_temp.try(v_ops, format('update tasks set status = ''cancelled'', status_reason = ''x'' where id = %L', v)) like '%call result%' and pg_temp.try(v_ops, format('update tasks set due_date = due_date + 1 where id = %L', v)) like '%call result%');
  select id into v from service_commitments where warranty_id = w and visit_no = 1;
  perform pg_temp.chk('S3 warranty voided: its calls are cancelled', (select count(*) > 0 from tasks t2 join service_commitments s on s.id = t2.ref_id where s.warranty_id = w and t2.status = 'open'));
  update warranties set voided_at = now() where id = w; perform pg_temp.commit_now();
  perform pg_temp.chk('S3 (after)', not exists (select 1 from tasks t2 join service_commitments s on s.id = t2.ref_id where s.warranty_id = w and t2.status = 'open'));

  -- one customer, two calls in one week: one person, one phone call
  insert into amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date, status) values (v_org, c[13], v_ro, v_plan, mon + 15, mon + 380, 'active') returning id into x;
  perform pg_temp.commit_now();
  a := pg_temp.amc(v_org, c[13], v_ro, v_plan, mon + 23); perform pg_temp.commit_now();
  update service_commitments set status = 'cancelled', cancelled_at = now() where contract_id = a;
  j := public._amc_daily_run(v_org, mon + 14);
  perform pg_temp.chk('AC9 two calls for one customer in a week go to one person', (select count(*) = 2 and count(distinct assignee_id) = 1 from tasks where ref_id in (a, (select id from service_commitments where contract_id = x and visit_no = 1))), j::text);

  -- paired AMC + warranty
  insert into warranties (org_id, customer_id, product_id, start_date, expiry_date) values (v_org, c[10], v_ro, mon + 21, mon + 386) returning id into w;
  insert into amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date, status) values (v_org, c[10], v_ro, v_plan, mon + 21, mon + 386, 'active') returning id into x;
  perform pg_temp.commit_now();
  select covered_by_commitment_id into v from service_commitments where warranty_id = w and covered_by_commitment_id is not null order by visit_no limit 1;
  update service_commitments set current_due_date = mon + 22 where id = v or covered_by_commitment_id = v;
  perform public._amc_daily_run(v_org, mon + 21);
  perform pg_temp.chk('X7 AMC and warranty together: one call, marked as both', (select title like 'AMC + Warranty service%' from tasks where ref_id = v) and not exists (select 1 from tasks t2 join service_commitments s on s.id = t2.ref_id where s.warranty_id = w));

  -- ---------- who has the calls ----------
  update tasks set status = 'done' where org_id = v_org and ref_type in ('amc_renewal', 'service_visit') and status = 'open';
  mon := mon + 70;
  for i in 1..4 loop k[i] := pg_temp.amc(v_org, c[i], v_ro, v_plan, mon + 7); end loop; perform pg_temp.commit_now(); delete from service_commitments where org_id = v_org;
  perform public._amc_daily_run(v_org, mon);
  select count(*) into n from tasks where org_id = v_org and assignee_id = s1 and status = 'open';
  update profiles set receives_new_leads = false where id = s1; delete from notifications where org_id = v_org;
  j := public._amc_daily_run(v_org, mon);
  perform pg_temp.chk('R2 a person is paused: open calls go to the others', n = 2 and (j ->> 'shared_again')::int = 2 and not exists (select 1 from tasks where assignee_id = s1 and org_id = v_org and status = 'open') and (select count(*) = 4 from tasks where org_id = v_org and assignee_id = s2 and status = 'open'), j::text);
  update profiles set is_active = false where id = s2; j := public._amc_daily_run(v_org, mon);
  perform pg_temp.chk('AC9 no sales person left: the master gets them all', (select count(*) = 4 from tasks where org_id = v_org and assignee_id = v_master and status = 'open'), j::text);
  perform public._amc_daily_run(v_org, mon);
  perform pg_temp.chk('AC4 and the operations manager is told once', (select count(*) = 1 from notifications where org_id = v_org and type = 'amc_calls_no_sales' and role = 'operation_admin'));

  -- ---------- settings, rights, errors ----------
  update settings set amc_renewal_task_days = 30, amc_escalate_days = 5 where org_id = v_org;
  x := pg_temp.amc(v_org, c[5], v_ro, v_plan, mon + 34); perform pg_temp.commit_now(); perform public._amc_daily_run(v_org, mon);
  perform pg_temp.chk('AC7 a changed setting counts on the next run', (select due_date = mon + 4 from tasks where ref_id = x));
  perform pg_temp.chk('AC7 impossible values are refused', pg_temp.try(v_master, format('update settings set amc_renewal_task_days = 0 where org_id = %L', v_org)) like '%check constraint%' and pg_temp.try(v_master, format('update settings set amc_escalate_days = 31 where org_id = %L', v_org)) like '%check constraint%'
    and pg_temp.try(v_master, format('update settings set amc_service_call_days = 15 where org_id = %L', v_org)) like '%check constraint%');
  perform pg_temp.chk('G only the master runs it by hand', pg_temp.try(v_ops, 'select public.run_amc_automation_now()') like '%Only the master%' and pg_temp.try(v_master, 'select public.run_amc_automation_now()') = 'no error');
  select count(*) into n from tasks where org_id = v_org; select count(*) into n2 from notifications where org_id = v_org;
  perform pg_temp.chk('AC3 pressing Run now a second time creates nothing', pg_temp.try(v_master, 'select public.run_amc_automation_now()') = 'no error'
    and (select count(*) from tasks where org_id = v_org) = n and (select count(*) from notifications where org_id = v_org) = n2);
  perform pg_temp.chk('G the nightly functions are closed to the app', not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname in ('amc_daily_tick') or p.proname ~ '^_(amc_|trg_amc|trg_profile_is_test)')
    and p.proname <> '_amc_assign_deadman_check' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')) and p.proname in ('amc_daily_tick', '_amc_daily_run', '_amc_call_pick', '_amc_renewal_task', '_amc_refresh_statuses', '_amc_task_customer', '_trg_amc_service_task_sync')));
  perform pg_temp.chk('G a sales person cannot mark themselves as test', pg_temp.try(s3, format('update profiles set is_test = true where id = %L', s3)) like '%Only the master%' and pg_temp.try(v_master, format('update profiles set is_test = true where id = %L', s3)) = 'no error');
  perform pg_temp.chk('G run history: office only', (select count(*) > 10 from amc_automation_runs where org_id = v_org) and pg_temp.try(v_master, format('delete from amc_automation_runs where org_id = %L', v_org)) like '%permission denied%');
  perform pg_temp.chk('status refresh still works for the AMC page', pg_temp.try(v_ops, format('select public.refresh_amc_statuses(%L)', v_org)) = 'no error' and pg_temp.try(s3, format('select public.refresh_amc_statuses(%L)', v_org)) like '%only master%' and (select status = 'expired' from amc_contracts where id = k[9]));
  perform pg_temp.chk('jobs at 00:10 and 06:30 IST', (select string_agg(jobname || ' ' || schedule, ', ' order by jobname) from cron.job where jobname like 'amc-daily%') = 'amc-daily-deadman 0 1 * * *, amc-daily-tick 40 18 * * *');
  perform public.amc_daily_tick();
  perform pg_temp.chk('the nightly job reports that it ran', (select last_run_at > now() and last_status = 'ok' from cron_job_heartbeats where job_key = 'amc_daily_tick'), (select coalesce(last_error, '') from cron_job_heartbeats where job_key = 'amc_daily_tick'));
  perform pg_temp.chk('no errors were reported', not exists (select 1 from notifications where org_id = v_org and type = 'service_ledger_error') and not exists (select 1 from amc_automation_runs where org_id = v_org and error is not null),
    coalesce((select string_agg(error, ' / ') from amc_automation_runs where org_id = v_org), ''));
  raise exception 'RESULTS%', E'\n' || (select string_agg(z.line, E'\n' order by z.n) from pg_temp.res z);
end $t$;
