-- Technician scorecard, feature 5: technician_my_scorecard(p_month) — build-docs/features/tech-scorecard-technician-view.md
-- The signed-in technician's own score for one month, for the app Profile. No technician parameter: the row is resolved
-- from auth.uid(), so nobody can ask for someone else's card. Same figures as report_technician_scorecard (both read
-- _technician_scorecard_rows), but the result is built from an allow-list: score, grade, pillar points and the non-money
-- metric values. Revenue, cost, profit, margins and referral money are never returned (their metrics keep points only).
-- A test technician still gets their own card (so it can be tried in the app); an inactive one too.
create or replace function public.technician_my_scorecard(p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tech record;
  r jsonb;
  e jsonb;
begin
  if p_month is null then
    raise exception 'technician_my_scorecard: p_month is required';
  end if;
  if date_trunc('month', p_month) > date_trunc('month', (now() at time zone 'Asia/Kolkata')::date) then
    raise exception 'technician_my_scorecard: month is in the future';
  end if;

  select t.id, t.org_id into v_tech
    from public.technicians t
   where t.profile_id = auth.uid()
   order by t.created_at desc
   limit 1;
  if v_tech.id is null then
    raise exception 'not permitted: only technicians have a scorecard';
  end if;

  r := public._technician_scorecard_rows(v_tech.org_id, p_month, v_tech.id);
  e := r -> 'technicians' -> 0;  -- null when the technician did not exist yet in that month

  return jsonb_build_object(
    'month', r -> 'month',
    'as_of', r -> 'as_of',
    'config_missing', r -> 'config_missing',
    'scorecard', case when e is null then null else jsonb_build_object(
      'score', e -> 'score',
      'grade', e -> 'grade',
      'points_available', e -> 'points_available',
      'pillars', e -> 'pillars',
      'metrics', (
        select coalesce(jsonb_agg(
                 case when m ->> 'key' in ('net_margin_pct', 'gross_margin_pct', 'referral_revenue')
                      then jsonb_build_object('key', m -> 'key', 'pillar', m -> 'pillar', 'points', m -> 'points', 'earned', m -> 'earned')
                      else jsonb_build_object('key', m -> 'key', 'pillar', m -> 'pillar', 'points', m -> 'points', 'earned', m -> 'earned',
                                              'value', m -> 'value', 'zero_at', m -> 'zero_at', 'full_at', m -> 'full_at') end
                 order by o), '[]'::jsonb)
          from jsonb_array_elements(e -> 'metrics') with ordinality as x(m, o))
    ) end
  );
end;
$$;
revoke all on function public.technician_my_scorecard(date) from public, anon;
grant execute on function public.technician_my_scorecard(date) to authenticated;
