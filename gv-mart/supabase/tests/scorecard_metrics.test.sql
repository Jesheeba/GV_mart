-- Rolled-back test for 20270217100100_scorecard_metrics.sql (build-docs/features/tech-scorecard-scoring.md).
-- Run as ONE request: rehearsal helpers + the migration + this block. Ends in RAISE EXCEPTION 'RESULTS' (nothing is committed).
do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_tp uuid; v_n int; v_sum numeric; v_err text; v_missing int;
begin
  -- AC1: every existing org was seeded with 14 rows totalling 100
  select count(*) into v_missing from organizations o
   where (select count(*) from scorecard_metrics m where m.org_id = o.id) <> 14
      or (select sum(points) from scorecard_metrics m where m.org_id = o.id) <> 100;
  perform pg_temp.chk('AC1 existing orgs: 14 rows, 100 points each', v_missing = 0, v_missing::text);

  -- AC1: a new org is seeded by the trigger (triggers on for this insert)
  insert into organizations (name) values ('__TEST_scorecard_metrics') returning id into v_org;
  select count(*), sum(points) into v_n, v_sum from scorecard_metrics where org_id = v_org;
  perform pg_temp.chk('AC1 new org seeded 14 rows / 100 points', v_n = 14 and v_sum = 100, v_n || ' / ' || v_sum);
  select sum(points) into v_sum from scorecard_metrics where org_id = v_org and pillar = 'profitability';
  perform pg_temp.chk('pillar maxima match photo 4 (profitability 25)', v_sum = 25, v_sum::text);
  perform pg_temp.chk('pillar maxima match photo 4 (all six)',
    (select string_agg(pillar || '=' || s, ',' order by pillar) from (select pillar, sum(points)::int s from scorecard_metrics where org_id = v_org group by pillar) x)
    = 'attendance=10,customer_experience=10,productivity=20,profitability=25,sales_contribution=10,service_quality=25');

  execute 'set local session_replication_role = replica';
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_tp := pg_temp.mkuser('technician', v_org);
  execute 'set local session_replication_role = origin';

  -- valid save: move 2 points from late_days to attendance_pct (total stays 100)
  perform pg_temp.as_user(v_master);
  select count(*) into v_n from public.set_scorecard_metrics('[{"key":"attendance_pct","points":8,"zero_at":85,"full_at":100},{"key":"late_days","points":2,"zero_at":5,"full_at":0}]'::jsonb);
  perform pg_temp.chk('valid save returns all 14 rows', v_n = 14, v_n::text);
  perform pg_temp.chk('valid save stored', (select points = 8 and zero_at = 85 from scorecard_metrics where org_id = v_org and key = 'attendance_pct'));
  select count(*) into v_n from scorecard_metrics;
  perform pg_temp.chk('master reads own org rows only (14)', v_n = 14, v_n::text);

  -- AC2: 99-point save refused, nothing changes
  begin perform public.set_scorecard_metrics('[{"key":"attendance_pct","points":7,"zero_at":85,"full_at":100}]'::jsonb); v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 99 points refused with message', v_err = 'Points must total 100 (now 99)', v_err);
  perform pg_temp.chk('AC2 nothing changed after refusal', (select points = 8 from scorecard_metrics where org_id = v_org and key = 'attendance_pct'));

  -- whole pillar deactivated -> refused (points rebalanced so only the pillar rule fails)
  begin perform public.set_scorecard_metrics('[{"key":"avg_rating","points":7,"zero_at":3.5,"full_at":4.8,"is_active":false},{"key":"review_count","points":3,"zero_at":0,"full_at":20,"is_active":false},{"key":"rework_pct","points":22,"zero_at":10,"full_at":2}]'::jsonb); v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('whole pillar inactive refused', v_err like 'Each pillar needs%customer_experience%', v_err);

  -- zero_at = full_at refused; unknown key refused; empty payload refused; non-positive points refused
  begin perform public.set_scorecard_metrics('[{"key":"late_days","points":2,"zero_at":3,"full_at":3}]'::jsonb); v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('zero_at = full_at refused', v_err like '%check%', v_err);
  begin perform public.set_scorecard_metrics('[{"key":"bogus","points":2,"zero_at":3,"full_at":1}]'::jsonb); v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('unknown key refused', v_err like 'unknown scorecard metric%', v_err);
  begin perform public.set_scorecard_metrics('[]'::jsonb); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('empty payload refused', v_err like '%required%', v_err);
  begin perform public.set_scorecard_metrics('[{"key":"late_days","points":0,"zero_at":5,"full_at":0}]'::jsonb); v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('0 points refused (deactivate instead)', v_err like '%check%', v_err);

  -- direct writes refused even for the master (RPC only)
  begin update scorecard_metrics set points = 50 where org_id = v_org and key = 'late_days'; get diagnostics v_n = row_count; v_err := 'rows ' || v_n;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('direct update refused', v_err like '%permission denied%', v_err);
  perform pg_temp.as_pg();

  -- AC3: non-master can't save and reads nothing
  foreach v_err in array array['ops', 'tech'] loop
    perform pg_temp.as_user(case when v_err = 'ops' then v_ops else v_tp end);
    select count(*) into v_n from scorecard_metrics;
    perform pg_temp.chk('AC3 ' || v_err || ' reads 0 rows', v_n = 0, v_n::text);
    declare e text; begin
      begin perform public.set_scorecard_metrics('[{"key":"late_days","points":2,"zero_at":5,"full_at":0}]'::jsonb); e := 'no error';
      exception when others then e := sqlerrm; end;
      perform pg_temp.chk('AC3 ' || v_err || ' save refused', e like 'not permitted%', e);
    end;
    perform pg_temp.as_pg();
  end loop;

  -- AC4: scoring maths
  perform pg_temp.chk('AC4 at zero_at -> 0', public._scorecard_points(80, 6, 80, 100) = 0);
  perform pg_temp.chk('AC4 at full_at -> full', public._scorecard_points(100, 6, 80, 100) = 6);
  perform pg_temp.chk('AC4 midway -> half', public._scorecard_points(90, 6, 80, 100) = 3);
  perform pg_temp.chk('AC4 clamped above', public._scorecard_points(130, 6, 80, 100) = 6);
  perform pg_temp.chk('AC4 clamped below', public._scorecard_points(10, 6, 80, 100) = 0);
  perform pg_temp.chk('AC4 lower is better: rework 6% between 10 and 2 -> half of 12', public._scorecard_points(6, 12, 10, 2) = 6);
  perform pg_temp.chk('AC4 lower is better: 0% -> full, 15% -> 0', public._scorecard_points(0, 12, 10, 2) = 12 and public._scorecard_points(15, 12, 10, 2) = 0);
  perform pg_temp.chk('AC4 no data -> null', public._scorecard_points(null, 6, 80, 100) is null);
  -- AC5: grade boundaries
  perform pg_temp.chk('AC5 grades', public._scorecard_grade(90) = 'A+' and public._scorecard_grade(89.99) = 'A' and public._scorecard_grade(80) = 'A'
    and public._scorecard_grade(70) = 'B' and public._scorecard_grade(60) = 'C' and public._scorecard_grade(59.99) = 'D' and public._scorecard_grade(null) is null);

  -- audit + grants
  select count(*) into v_n from audit_log where org_id = v_org and table_name = 'scorecard_metrics' and action = 'UPDATE';
  perform pg_temp.chk('audit rows for the valid save (2 updates)', v_n = 2, v_n::text);
  perform pg_temp.chk('grants: anon no EXECUTE on set_scorecard_metrics; helpers private',
    not has_function_privilege('anon', 'public.set_scorecard_metrics(jsonb)', 'execute')
    and has_function_privilege('authenticated', 'public.set_scorecard_metrics(jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public._scorecard_points(numeric,numeric,numeric,numeric)', 'execute')
    and not has_function_privilege('authenticated', 'public._seed_scorecard_metrics(uuid)', 'execute')
    and not has_table_privilege('anon', 'public.scorecard_metrics', 'select')
    and not has_table_privilege('authenticated', 'public.scorecard_metrics', 'update'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
