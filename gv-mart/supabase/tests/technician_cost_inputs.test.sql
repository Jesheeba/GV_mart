-- Rolled-back test for 20270217100000_technician_cost_inputs.sql (build-docs/features/tech-scorecard-cost-inputs.md).
-- Run as ONE request: rehearsal helpers (pg_temp.chk / mkuser / as_user / as_pg) + the migration + this block.
-- Ends in RAISE EXCEPTION 'RESULTS', so nothing is committed. Throwaway __TEST_ organisations only.
do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_ops uuid; v_tp uuid; v_tp2 uuid; v_t uuid; v_t_other uuid;
  r jsonb; v_err text; v_n int; v_audit_before int;
begin
  execute 'set local session_replication_role = replica';
  insert into organizations (name) values ('__TEST_cost_inputs') returning id into v_org;
  insert into organizations (name) values ('__TEST_cost_inputs_other') returning id into v_org2;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_tp := pg_temp.mkuser('technician', v_org);
  v_tp2 := pg_temp.mkuser('technician', v_org2);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp, true) returning id into v_t;
  insert into technicians (org_id, profile_id, is_active) values (v_org2, v_tp2, true) returning id into v_t_other;
  -- Dec 2026 payroll row: salary 20000 + 0 revenue - 100 late - 0 rework, incentive 10000, petrol 900 + 100, mobile 300
  insert into salaries (org_id, technician_id, period, base, revenue_component, late_deduction, rework_deduction, incentives,
                        petrol_amount, maintenance_amount, recharge_amount, net)
  values (v_org, v_t, date '2026-12-01', 20000, 0, 100, 0, 10000, 900, 100, 300, 31200);
  execute 'set local session_replication_role = origin';
  select count(*) into v_audit_before from audit_log where org_id = v_org;

  -- AC1: master sets Food 2500 from Dec 2026 (RLS insert as authenticated)
  perform pg_temp.as_user(v_master);
  insert into technician_cost_profile (org_id, technician_id, effective_month, accommodation, food, esi_pf, other)
  values (v_org, v_t, date '2026-12-01', 2000, 2500, 1500, 4500);
  perform pg_temp.chk('AC1 Dec food = 2500', (public.technician_employee_cost(v_t, date '2026-12-15') ->> 'food')::numeric = 2500);
  perform pg_temp.chk('AC1 Jan food = 2500 (carries forward)', (public.technician_employee_cost(v_t, date '2027-01-01') ->> 'food')::numeric = 2500);
  perform pg_temp.chk('AC1 Nov food = 0 (before effective month)', (public.technician_employee_cost(v_t, date '2026-11-30') ->> 'food')::numeric = 0);

  -- AC2: Food 3000 from Feb 2027 leaves Dec/Jan unchanged
  insert into technician_cost_profile (org_id, technician_id, effective_month, food) values (v_org, v_t, date '2027-02-01', 3000);
  perform pg_temp.chk('AC2 Jan food still 2500', (public.technician_employee_cost(v_t, date '2027-01-31') ->> 'food')::numeric = 2500);
  perform pg_temp.chk('AC2 Feb food 3000', (public.technician_employee_cost(v_t, date '2027-02-10') ->> 'food')::numeric = 3000);
  perform pg_temp.chk('AC2 Dec fixed_from = 2026-12-01', public.technician_employee_cost(v_t, date '2026-12-01') ->> 'fixed_from' = '2026-12-01');

  -- AC3: overtime 1000 for Dec only (upsert path used by the app)
  insert into technician_month_costs (org_id, technician_id, period, overtime, travel, rewards) values (v_org, v_t, date '2026-12-01', 500, 2000, 1500);
  insert into technician_month_costs (org_id, technician_id, period, overtime, travel, rewards) values (v_org, v_t, date '2026-12-01', 1000, 2000, 1500)
    on conflict (technician_id, period) do update set overtime = excluded.overtime, travel = excluded.travel, rewards = excluded.rewards;
  perform pg_temp.chk('AC3 Dec overtime 1000 after upsert', (public.technician_employee_cost(v_t, date '2026-12-01') ->> 'overtime')::numeric = 1000);
  perform pg_temp.chk('AC3 Jan overtime 0', (public.technician_employee_cost(v_t, date '2027-01-01') ->> 'overtime')::numeric = 0);

  -- AC6: 11 lines, total = sum = payroll net + fixed + month items
  r := public.technician_employee_cost(v_t, date '2026-12-01');
  perform pg_temp.chk('AC6 payroll lines (salary 19900, incentive 10000, petrol 1000, mobile 300)',
    (r ->> 'salary')::numeric = 19900 and (r ->> 'incentive')::numeric = 10000 and (r ->> 'petrol')::numeric = 1000 and (r ->> 'mobile')::numeric = 300, r::text);
  perform pg_temp.chk('AC6 total = net 31200 + fixed 10500 + month 4500 = 46200', (r ->> 'total')::numeric = 46200, r::text);
  perform pg_temp.chk('AC6 payroll_computed true for Dec', (r ->> 'payroll_computed')::boolean);
  r := public.technician_employee_cost(v_t, date '2027-01-01');
  perform pg_temp.chk('edge: no payroll row -> payroll lines 0, payroll_computed false',
    not (r ->> 'payroll_computed')::boolean and (r ->> 'salary')::numeric = 0 and (r ->> 'total')::numeric = 10500, r::text);

  -- AC5: negative / not-first-of-month refused by the DB
  begin insert into technician_month_costs (org_id, technician_id, period, travel) values (v_org, v_t, date '2027-03-01', -1); v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 negative amount refused', v_err like '%check%', v_err);
  begin insert into technician_cost_profile (org_id, technician_id, effective_month) values (v_org, v_t, date '2027-03-05'); v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: effective month not 1st refused', v_err like '%check%', v_err);

  -- cross-org: master cannot attach a cost row to another org's technician (with check), nor read it via RPC
  begin insert into technician_month_costs (org_id, technician_id, period, travel) values (v_org, v_t_other, date '2026-12-01', 1); v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('cross-org technician refused on insert', v_err like '%row-level security%', v_err);
  begin r := public.technician_employee_cost(v_t_other, date '2026-12-01'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('cross-org technician refused by RPC', v_err like '%not found%', v_err);
  begin r := public.technician_employee_cost(null, date '2026-12-01'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('null technician refused', v_err like '%required%', v_err);

  -- master removes the Feb 2027 fixed row -> Feb falls back to the Dec amounts; month rows can't be deleted (set to 0 instead)
  delete from technician_cost_profile where technician_id = v_t and effective_month = date '2027-02-01';
  perform pg_temp.chk('remove fixed row: Feb food back to 2500', (public.technician_employee_cost(v_t, date '2027-02-01') ->> 'food')::numeric = 2500);
  begin delete from technician_month_costs where technician_id = v_t; v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('month rows not deletable by clients', v_err like '%permission denied%', v_err);
  perform pg_temp.as_pg();

  -- AC4: non-master (operation_admin, technician) sees nothing, can't write, can't call the RPC
  foreach v_err in array array['ops', 'tech'] loop
    perform pg_temp.as_user(case when v_err = 'ops' then v_ops else v_tp end);
    select count(*) into v_n from technician_cost_profile;
    perform pg_temp.chk('AC4 ' || v_err || ' reads 0 profile rows', v_n = 0, v_n::text);
    select count(*) into v_n from technician_month_costs;
    perform pg_temp.chk('AC4 ' || v_err || ' reads 0 month rows', v_n = 0, v_n::text);
    declare e text; begin
      begin insert into technician_month_costs (org_id, technician_id, period, travel) values (v_org, v_t, date '2027-04-01', 1); e := 'no error';
      exception when others then e := sqlerrm; end;
      perform pg_temp.chk('AC4 ' || v_err || ' insert refused', e like '%row-level security%', e);
      begin r := public.technician_employee_cost(v_t, date '2026-12-01'); e := 'no error'; exception when others then e := sqlerrm; end;
      perform pg_temp.chk('AC4 ' || v_err || ' RPC refused', e like 'not permitted%', e);
    end;
    perform pg_temp.as_pg();
  end loop;

  -- audit trail written for the master's changes (2 profile inserts + 1 profile delete + 1 insert + 1 update on month costs)
  select count(*) - v_audit_before into v_n from audit_log
   where org_id = v_org and table_name in ('technician_cost_profile', 'technician_month_costs');
  perform pg_temp.chk('audit rows written (5)', v_n = 5, v_n::text);

  -- AC7: grants
  perform pg_temp.chk('AC7 anon has no EXECUTE on technician_employee_cost',
    not has_function_privilege('anon', 'public.technician_employee_cost(uuid,date)', 'execute'));
  perform pg_temp.chk('AC7 authenticated may call technician_employee_cost',
    has_function_privilege('authenticated', 'public.technician_employee_cost(uuid,date)', 'execute'));
  perform pg_temp.chk('AC7 nobody but owner calls _technician_employee_cost',
    not has_function_privilege('authenticated', 'public._technician_employee_cost(uuid,uuid,date)', 'execute')
    and not has_function_privilege('anon', 'public._technician_employee_cost(uuid,uuid,date)', 'execute'));
  perform pg_temp.chk('AC7 anon has no table privileges',
    not has_table_privilege('anon', 'public.technician_cost_profile', 'select')
    and not has_table_privilege('anon', 'public.technician_month_costs', 'select'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
