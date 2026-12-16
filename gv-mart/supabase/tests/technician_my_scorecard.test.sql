-- Rolled-back test for 20270217100300_technician_my_scorecard.sql (build-docs/features/tech-scorecard-technician-view.md).
-- Run as ONE request: rehearsal helpers + 20270217100000..100300 + this block. Ends in RAISE EXCEPTION 'RESULTS'.
do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_ops uuid; v_pa uuid; v_pt uuid; v_pn uuid; v_other uuid;
  tA uuid; tT uuid; tN uuid; t_other uuid; c1 uuid; tk uuid; v1 uuid; i1 uuid;
  rep jsonb; mine jsonb; a jsonb; s jsonb; v_err text; v_keys text;
  day timestamptz := (date '2026-01-01')::timestamp at time zone 'Asia/Kolkata';
begin
  execute 'set local session_replication_role = replica';
  insert into organizations (name) values ('__TEST_my_scorecard') returning id into v_org;
  insert into organizations (name) values ('__TEST_my_scorecard_other') returning id into v_org2;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  perform public._seed_scorecard_metrics(v_org);
  perform public._seed_scorecard_metrics(v_org2);
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_pa := pg_temp.mkuser('technician', v_org);
  v_pt := pg_temp.mkuser('technician', v_org);
  v_pn := pg_temp.mkuser('technician', v_org);
  v_other := pg_temp.mkuser('technician', v_org2);
  insert into technicians (org_id, profile_id, is_active, created_at) values (v_org, v_pa, true, '2025-12-01') returning id into tA;
  insert into technicians (org_id, profile_id, is_active, is_test, created_at) values (v_org, v_pt, true, true, '2025-12-01') returning id into tT;
  insert into technicians (org_id, profile_id, is_active, created_at) values (v_org, v_pn, true, '2026-03-01') returning id into tN; -- joined after Jan
  insert into technicians (org_id, profile_id, is_active, created_at) values (v_org2, v_other, true, '2025-12-01') returning id into t_other;
  insert into customers (org_id, name) values (v_org, '__TEST_ c1') returning id into c1;
  -- A: one attended day, one completed paid call with a 1000 bill, a rating, a lead
  insert into attendance (org_id, technician_id, date, check_in_at, check_out_at, is_late)
    values (v_org, tA, '2026-01-05', day + interval '4 days 9 hours', day + interval '4 days 18 hours', false);
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, c1, 'paid', 'completed', day + interval '4 days 8 hours') returning id into tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, tk, tA, day + interval '4 days 10 hours', 'completed');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, tk, tA, day + interval '4 days 10 hours', day + interval '4 days 12 hours') returning id into v1;
  insert into invoices (org_id, customer_id, type, total, gst, created_at) values (v_org, c1, 'spare', 1180, 180, day + interval '4 days 13 hours') returning id into i1;
  update service_tickets set invoice_id = i1 where id = tk;
  insert into ratings (org_id, visit_id, stars) values (v_org, v1, 5);
  insert into leads (org_id, name, owner_id, status, created_at) values (v_org, '__TEST_ l1', tA, 'won', day + interval '2 days');
  -- test technician: one attended day
  insert into attendance (org_id, technician_id, date, check_in_at, check_out_at) values (v_org, tT, '2026-01-05', day + interval '4 days 9 hours', day + interval '4 days 18 hours');
  execute 'set local session_replication_role = origin';

  perform pg_temp.as_user(v_master);
  rep := public.report_technician_scorecard(date '2026-01-01');
  perform pg_temp.as_pg();
  select e into a from jsonb_array_elements(rep -> 'technicians') e where e ->> 'technician_id' = tA::text;

  perform pg_temp.as_user(v_pa);
  mine := public.technician_my_scorecard(date '2026-01-20');
  perform pg_temp.as_pg();
  s := mine -> 'scorecard';

  -- AC3 same points as the master report
  perform pg_temp.chk('AC3 score/grade/points_available = master report', s -> 'score' = a -> 'score' and s -> 'grade' = a -> 'grade'
    and s -> 'points_available' = a -> 'points_available' and (s ->> 'score') is not null, (s ->> 'score') || ' vs ' || (a ->> 'score'));
  perform pg_temp.chk('AC3 pillars identical', s -> 'pillars' = a -> 'pillars');
  perform pg_temp.chk('AC3 every metric earned identical', not exists (
    select 1 from jsonb_array_elements(s -> 'metrics') x join jsonb_array_elements(a -> 'metrics') y on y ->> 'key' = x ->> 'key'
     where x -> 'earned' is distinct from y -> 'earned') and jsonb_array_length(s -> 'metrics') = 14);

  -- AC2 exact key sets, no money anywhere
  select string_agg(k, ',' order by k) into v_keys from jsonb_object_keys(mine) k;
  perform pg_temp.chk('AC2 top keys', v_keys = 'as_of,config_missing,month,scorecard', v_keys);
  select string_agg(k, ',' order by k) into v_keys from jsonb_object_keys(s) k;
  perform pg_temp.chk('AC2 scorecard keys', v_keys = 'grade,metrics,pillars,points_available,score', v_keys);
  perform pg_temp.chk('AC2 money metrics carry points only', not exists (
    select 1 from jsonb_array_elements(s -> 'metrics') m
     where m ->> 'key' in ('net_margin_pct', 'gross_margin_pct', 'referral_revenue')
       and (select string_agg(k, ',' order by k) from jsonb_object_keys(m) k) <> 'earned,key,pillar,points'));
  perform pg_temp.chk('AC2 pillar keys and other metric keys exact', not exists (
      select 1 from jsonb_array_elements(s -> 'pillars') p
       where (select string_agg(k, ',' order by k) from jsonb_object_keys(p) k) <> 'available,earned,max,pillar')
    and not exists (
      select 1 from jsonb_array_elements(s -> 'metrics') m
       where m ->> 'key' not in ('net_margin_pct', 'gross_margin_pct', 'referral_revenue')
         and (select string_agg(k, ',' order by k) from jsonb_object_keys(m) k) <> 'earned,full_at,key,pillar,points,value,zero_at'));
  perform pg_temp.chk('non-money metric values kept (rating 5, conversion 100)',
    (select (m ->> 'value')::numeric from jsonb_array_elements(s -> 'metrics') m where m ->> 'key' = 'avg_rating') = 5
    and (select (m ->> 'value')::numeric from jsonb_array_elements(s -> 'metrics') m where m ->> 'key' = 'lead_conversion_pct') = 100);

  -- test technician sees own card; joined later -> scorecard null; other org's tech gets own org only
  perform pg_temp.as_user(v_pt);
  mine := public.technician_my_scorecard(date '2026-01-01');
  perform pg_temp.as_pg();
  perform pg_temp.chk('test technician gets own card', mine -> 'scorecard' is not null and jsonb_typeof(mine -> 'scorecard') = 'object', mine::text);
  perform pg_temp.as_user(v_pn);
  mine := public.technician_my_scorecard(date '2026-01-01');
  perform pg_temp.as_pg();
  perform pg_temp.chk('not yet joined -> scorecard null', jsonb_typeof(mine -> 'scorecard') = 'null', mine::text);
  perform pg_temp.as_user(v_other);
  mine := public.technician_my_scorecard(date '2026-01-01');
  perform pg_temp.as_pg();
  perform pg_temp.chk('other org technician: own (empty) card, nothing of org 1', (mine #>> '{scorecard,score}') is distinct from (a ->> 'score')
    and (select (m ->> 'value') from jsonb_array_elements(mine #> '{scorecard,metrics}') m where m ->> 'key' = 'avg_rating') is null, mine::text);

  -- AC5 non-technicians refused; AC1 no parameter to name another technician
  perform pg_temp.as_user(v_ops);
  begin mine := public.technician_my_scorecard(date '2026-01-01'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 operation admin refused', v_err like 'not permitted%', v_err);
  perform pg_temp.as_user(v_master);
  begin mine := public.technician_my_scorecard(date '2026-01-01'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 master refused', v_err like 'not permitted%', v_err);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 single signature, date only', (select count(*) from pg_proc where proname = 'technician_my_scorecard') = 1
    and (select pg_get_function_identity_arguments(oid) from pg_proc where proname = 'technician_my_scorecard') = 'p_month date');

  -- bad input
  perform pg_temp.as_user(v_pa);
  begin mine := public.technician_my_scorecard((now() + interval '40 days')::date); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('future month refused', v_err like '%future%', v_err);
  begin mine := public.technician_my_scorecard(null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('null month refused', v_err like '%required%', v_err);
  perform pg_temp.as_pg();

  -- config missing
  delete from scorecard_metrics where org_id = v_org;
  perform pg_temp.as_user(v_pa);
  mine := public.technician_my_scorecard(date '2026-01-01');
  perform pg_temp.as_pg();
  perform pg_temp.chk('config missing -> flag, score null', (mine ->> 'config_missing')::boolean and (mine #>> '{scorecard,score}') is null, mine::text);

  perform pg_temp.chk('grants: authenticated yes, anon no',
    has_function_privilege('authenticated', 'public.technician_my_scorecard(date)', 'execute')
    and not has_function_privilege('anon', 'public.technician_my_scorecard(date)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
