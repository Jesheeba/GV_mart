-- Rollback for 20270115100100: restore report_product_sales exactly as it was (live md5 ab24e07fd46d068077ef9129bd4ee202).
CREATE OR REPLACE FUNCTION public.report_product_sales(p_from date, p_to date)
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
