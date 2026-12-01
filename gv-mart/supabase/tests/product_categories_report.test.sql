-- DB tests for 20270115100100_product_categories_report (Phase 4). Run ONLY after the migration, same transaction.
-- Ends in an unconditional RAISE, so everything rolls back. Uses REAL sales data read-only (the one category
-- assignment below is inside the rolled-back transaction).
create temp table res (n serial, line text);
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;

-- The pre-change function, verbatim (live md5 ab24e07f...), as a temp copy for parity.
create function pg_temp.old_report_product_sales(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public._report_org();
  v_from timestamptz;
  v_to timestamptz;
  v_result jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_product_sales: p_from and p_to are required';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with agg as (
    select ii.item_type,
           ii.item_id,
           sum(ii.qty)::bigint as qty,
           count(distinct ii.invoice_id) as invoice_count,
           sum(ii.qty * ii.price - ii.discount) as revenue,
           bool_or(ii.cost is null) as missing_cost,
           sum(ii.qty * ii.cost) as cost_sum
    from public.invoice_items ii
    where ii.org_id = v_org
      and not public._invoice_is_test(ii.invoice_id)
      and ii.item_type in ('product', 'spare')
      and ii.created_at >= v_from and ii.created_at < v_to
    group by ii.item_type, ii.item_id
  ),
  tot as (select coalesce(sum(revenue), 0) as revenue from agg),
  rows as (
    select a.item_type,
           a.item_id,
           coalesce(p.name, s.name, '—') as name,
           p.category as category,
           a.qty,
           a.invoice_count,
           round(a.revenue, 2) as revenue,
           case when a.missing_cost then null else round(a.cost_sum, 2) end as cost,
           case when a.missing_cost then null else round(a.revenue - a.cost_sum, 2) end as profit,
           case when not a.missing_cost and a.revenue > 0 then round((a.revenue - a.cost_sum) / a.revenue * 100, 1) end as margin_percent,
           case when t.revenue > 0 then round(a.revenue / t.revenue * 100, 1) else 0 end as share_percent,
           case when a.qty > 0 then round(a.revenue / a.qty, 2) else 0 end as avg_price
    from agg a
    cross join tot t
    left join public.products p on a.item_type = 'product' and p.id = a.item_id and p.org_id = v_org
    left join public.spares s on a.item_type = 'spare' and s.id = a.item_id and s.org_id = v_org
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'item_type', r.item_type,
      'item_id', r.item_id,
      'name', r.name,
      'category', r.category,
      'qty', r.qty,
      'invoice_count', r.invoice_count,
      'revenue', r.revenue,
      'cost', r.cost,
      'profit', r.profit,
      'margin_percent', r.margin_percent,
      'share_percent', r.share_percent,
      'avg_price', r.avg_price
    ) order by r.revenue desc, r.name, r.item_id), '[]'::jsonb)
  into v_result
  from rows r;
  return v_result;
end;
$function$;

do $t$
declare
  v_org uuid; v_staff uuid; v_new jsonb; v_old jsonb; v_stripped jsonb; v_prod uuid; v_cat uuid; v_row jsonb; n int;
begin
  -- the org with the most sold product/spare lines, and an active staff member of it
  select ii.org_id into v_org from invoice_items ii where ii.item_type in ('product','spare') group by ii.org_id order by count(*) desc limit 1;
  select p.id into v_staff from profiles p where p.org_id = v_org and p.role in ('master','operation_admin','sales_admin') and p.is_active order by (p.role = 'master') desc limit 1;
  perform pg_temp.chk('setup: found an org with sales and a staff member', v_org is not null and v_staff is not null);
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);

  v_new := public.report_product_sales(date '2020-01-01', current_date);
  v_old := pg_temp.old_report_product_sales(date '2020-01-01', current_date);
  select coalesce(jsonb_agg(e - 'product_category' order by o), '[]'::jsonb) into v_stripped from jsonb_array_elements(v_new) with ordinality as x(e, o);
  perform pg_temp.chk('AC10 parity: every row/total identical to before (new key removed)', v_stripped = v_old, jsonb_array_length(v_old)::text || ' rows');
  select count(*) into n from jsonb_array_elements(v_new) e where not (e ? 'product_category');
  perform pg_temp.chk('AC10 every row carries product_category', n = 0, n::text);
  select count(*) into n from jsonb_array_elements(v_new) e where e->>'product_category' is not null;
  perform pg_temp.chk('AC10 nothing categorised yet -> all null', n = 0, n::text);

  -- give one sold product a category (rolled back) and see it come through
  select (e->>'item_id')::uuid into v_prod from jsonb_array_elements(v_new) e where e->>'item_type' = 'product' limit 1;
  select id into v_cat from product_categories where org_id = v_org and name = 'Softener';
  if v_prod is not null then
    update products set product_category_id = v_cat where id = v_prod;
    v_new := public.report_product_sales(date '2020-01-01', current_date);
    select e into v_row from jsonb_array_elements(v_new) e where (e->>'item_id')::uuid = v_prod;
    perform pg_temp.chk('AC10 categorised product shows its category', v_row->>'product_category' = 'Softener', coalesce(v_row->>'product_category','null'));
    select count(*) into n from jsonb_array_elements(v_new) e where e->>'item_type' = 'spare' and e->>'product_category' is not null;
    perform pg_temp.chk('AC10 spares never get a category', n = 0, n::text);
    select coalesce(jsonb_agg(e - 'product_category' order by o), '[]'::jsonb) into v_stripped from jsonb_array_elements(v_new) with ordinality as x(e, o);
    perform pg_temp.chk('AC10 setting a category changes no numbers', v_stripped = v_old);
  else
    perform pg_temp.chk('AC10 categorised product shows its category (no product sales to test)', true, 'skipped');
  end if;

  perform set_config('request.jwt.claims', '', true);
  perform pg_temp.chk('ACL unchanged (authenticated + service_role only)',
    (select proacl::text from pg_proc where proname = 'report_product_sales') = '{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}',
    (select proacl::text from pg_proc where proname = 'report_product_sales'));
  perform pg_temp.chk('anon cannot execute report_product_sales', not has_function_privilege('anon', 'public.report_product_sales(date, date)', 'execute'));
  perform pg_temp.chk('still exactly one report_product_sales', (select count(*) from pg_proc where proname = 'report_product_sales') = 1);
end $t$;

do $r$
declare v_out text; v_fail int;
begin
  select string_agg(line, E'
' order by n), count(*) filter (where line like 'FAIL%') into v_out, v_fail from pg_temp.res;
  raise exception E'TEST RESULTS (rolled back) — % fail(s)
%', v_fail, v_out;
end $r$;
