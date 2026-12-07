-- Rollback for 20270130120000_pass_job: restores the 3 report bodies, drops the pass objects + visit outcome.
CREATE OR REPLACE FUNCTION public.report_performance(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public._report_org();
  v_from timestamptz;
  v_to timestamptz;
  v_result jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_performance: p_from and p_to are required';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with vis as (
    select sv.technician_id,
           count(*) as jobs,
           coalesce(sum(sv.service_charge), 0) as revenue,
           count(*) filter (where sv.needs_revisit is not true) as on_time,
           count(*) filter (where sv.timer_start is not null and sv.timer_end is not null) as timed,
           coalesce(sum(greatest(0, round(extract(epoch from (sv.timer_end - sv.timer_start)) / 60))) filter (where sv.timer_start is not null and sv.timer_end is not null), 0) as minutes
    from public.service_visits sv
    where sv.org_id = v_org and not public._visit_is_test(sv.id) and sv.timer_start >= v_from and sv.timer_start < v_to
    group by sv.technician_id
  ),
  rat as (
    select sv.technician_id, sum(r.stars) as star_sum, count(*) as cnt
    from public.ratings r
    join public.service_visits sv on sv.id = r.visit_id
    where r.org_id = v_org and sv.org_id = v_org and not public._visit_is_test(sv.id) and sv.timer_start >= v_from and sv.timer_start < v_to
    group by sv.technician_id
  ),
  led as (
    select l.owner_id as technician_id, count(*) as total, count(*) filter (where l.status = 'won') as won
    from public.leads l
    where l.org_id = v_org and not l.is_test and l.owner_id is not null and l.created_at >= v_from and l.created_at < v_to
    group by l.owner_id
  ),
  duty as (
    select a.technician_id, sum(extract(epoch from (a.check_out_at - a.check_in_at)) / 3600.0) as hours
    from public.attendance a
    where a.org_id = v_org and a.date >= p_from and a.date <= p_to
      and a.check_in_at is not null and a.check_out_at is not null and a.check_out_at > a.check_in_at
    group by a.technician_id
  ),
  inst as (
    select il.technician_id, sum(il.qty)::bigint as qty
    from public.installations_logged il
    where il.org_id = v_org and not public._visit_is_test(il.visit_id) and il.created_at >= v_from and il.created_at < v_to
    group by il.technician_id
  ),
  who as (
    select technician_id from vis union select technician_id from led
  ),
  rows as (
    select w.technician_id,
           coalesce(p.full_name, '—') as name,
           coalesce(v.jobs, 0) as jobs,
           case when coalesce(v.jobs, 0) > 0 then round(v.on_time * 100.0 / v.jobs, 1) end as on_time_percent,
           coalesce(v.revenue, 0) as revenue,
           case when coalesce(r.cnt, 0) > 0 then round(r.star_sum / r.cnt, 1) end as avg_rating,
           coalesce(r.cnt, 0) as review_count,
           case when coalesce(l.total, 0) > 0 then round(l.won * 100.0 / l.total, 1) end as conversion_percent,
           case when coalesce(v.timed, 0) > 0 then round(v.minutes::numeric / v.timed) end as avg_completion_minutes,
           case when coalesce(d.hours, 0) > 0 then round(coalesce(v.jobs, 0) / d.hours::numeric, 2) end as productivity,
           coalesce(i.qty, 0) as installations
    from who w
    left join vis v on v.technician_id = w.technician_id
    left join rat r on r.technician_id = w.technician_id
    left join led l on l.technician_id = w.technician_id
    left join duty d on d.technician_id = w.technician_id
    left join inst i on i.technician_id = w.technician_id
    left join public.technicians t on t.id = w.technician_id
    left join public.profiles p on p.id = t.profile_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.technician_id,
      'name', x.name,
      'role', 'technician',
      'jobs_done', x.jobs,
      'on_time_percent', x.on_time_percent,
      'revenue', x.revenue,
      'avg_rating', x.avg_rating,
      'review_count', x.review_count,
      'conversion_percent', x.conversion_percent,
      'avg_completion_minutes', x.avg_completion_minutes,
      'productivity_jobs_per_hour', x.productivity,
      'installations', x.installations
    ) order by x.revenue desc, x.name, x.technician_id), '[]'::jsonb)
  into v_result
  from rows x;
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.report_performance_efficiency(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public._report_org();
  v_from timestamptz;
  v_to timestamptz;
  v_result jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_performance_efficiency: p_from and p_to are required';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with vis as (
    select sv.technician_id,
           greatest(0, round(extract(epoch from (sv.timer_end - sv.timer_start)) / 60)) as actual_minutes,
           coalesce(
             ct.standard_minutes,
             case st.type
               when 'paid' then s.default_duration_paid_minutes
               when 'warranty' then s.default_duration_warranty_minutes
               when 'amc' then s.default_duration_amc_minutes
               when 'installation' then s.default_duration_installation_minutes
             end
           ) as standard_minutes
    from public.service_visits sv
    join public.service_tickets st on st.id = sv.ticket_id
    join public.settings s on s.org_id = v_org
    left join public.complaint_types ct on ct.id = st.complaint_type_id
    where sv.org_id = v_org and not public._visit_is_test(sv.id) and sv.timer_start >= v_from and sv.timer_start < v_to
      and sv.timer_start is not null and sv.timer_end is not null
  ),
  agg as (
    select technician_id, sum(standard_minutes) as std_sum, sum(actual_minutes) as act_sum, count(*) as n
    from vis
    where standard_minutes is not null
    group by technician_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.technician_id,
      'efficiency_percent', case when a.act_sum > 0 then round(a.std_sum * 100.0 / a.act_sum, 1) end,
      'efficiency_sample_count', a.n
    )), '[]'::jsonb)
  into v_result
  from agg a;
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_technician_public_stats(p_technician_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid;
  v_avg_rating numeric;
  v_completed_count integer;
begin
  select org_id into v_org_id from public.technicians where id = p_technician_id;
  if v_org_id is null or v_org_id is distinct from public.current_org_id() then
    raise exception 'get_technician_public_stats: technician % not found', p_technician_id;
  end if;

  select round(avg(r.stars), 1) into v_avg_rating
  from public.ratings r
  join public.service_visits sv on sv.id = r.visit_id
  where sv.technician_id = p_technician_id
    and not public._visit_is_test(sv.id);

  select count(*) into v_completed_count
  from public.service_visits sv
  where sv.technician_id = p_technician_id and sv.timer_end is not null
    and not public._visit_is_test(sv.id);

  return jsonb_build_object('avg_rating', v_avg_rating, 'completed_count', v_completed_count);
end;
$function$;
drop function if exists public.technician_pass_job(uuid, uuid, text, text);
drop function if exists public._pass_job_internal(uuid, uuid, uuid, text, text, boolean);
drop table if exists public.appointment_passes;
alter table public.service_visits drop constraint if exists service_visits_outcome_check;
alter table public.service_visits drop column if exists outcome;
