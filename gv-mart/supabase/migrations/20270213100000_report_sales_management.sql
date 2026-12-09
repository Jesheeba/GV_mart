-- Sales Management report (owner 2026-12-09, build-docs/features/sales-management-dashboard.md).
-- New read-only functions only. No table, trigger, policy or existing function is changed.
--
-- Revenue  = GST-excluded net (bill total - GST) of the bills in _report_invoice_base, so returns are already netted
--            in their refund month and test customers are left out — same bill set as every other report.
-- Pillars  = Product / Spare (counter) / Service (bill tied to a service visit; its spares count here only) / AMC / Rent.
-- Lines    = a bill's net revenue split across its product + spare lines by line value, so category, brand and model
--            figures add back up to the bill. Gift lines are left out (gift cost comes from gift_logs).
-- Cost     = the unit cost snapshot on the line. A missing OR ₹0 cost is "unknown" (live data has ₹0 costs on ₹8,500
--            ROs, which would read as 100% margin). A bill is "covered" when every line's cost is known; AMC and Rent
--            bills have no direct cost (their costs sit in expenses). GP and margins use covered bills only.
-- Net      = GP - non-voided expenses in the period, except category 'purchase' (stock is counted as cost when sold).
-- Costs, GP, NP, margins, product ranking and outstanding are master only (null for other staff).
begin;

-- one row per product/spare line of the bills in a window (return rows negative), with its share of the bill's net
create or replace function public._sales_mgmt_lines(p_org uuid, p_from_ts timestamptz, p_to_ts timestamptz)
returns table(invoice_id uuid, pillar text, is_return boolean, item_type item_type, item_id uuid, qty numeric, line_net numeric, cost_total numeric)
language sql stable security definer set search_path to 'public' as $$
  with b as (
    select bb.invoice_id, bb.is_return, bb.total - bb.gst as net,
           case when bb.class = 'service' then 'service' else bb.invoice_type::text end as pillar
    from public._report_invoice_base(p_org, p_from_ts, p_to_ts) bb
  ),
  l as (
    select b.invoice_id, b.pillar, b.is_return, b.net, ii.item_type, ii.item_id,
           case when b.is_return then -ii.qty else ii.qty end as sqty,
           greatest(ii.qty * ii.price - coalesce(ii.discount, 0), 0) as val,
           ii.cost
    from b
    join public.invoice_items ii on ii.invoice_id = b.invoice_id and ii.org_id = p_org
    where ii.item_type in ('product', 'spare')
  )
  select l.invoice_id, l.pillar, l.is_return, l.item_type, l.item_id, l.sqty,
         case when sum(l.val) over w > 0 then l.net * l.val / sum(l.val) over w else 0 end,
         case when l.cost > 0 then l.sqty * l.cost end
  from l
  window w as (partition by l.invoice_id, l.is_return)
$$;
revoke all on function public._sales_mgmt_lines(uuid, timestamptz, timestamptz) from public, anon, authenticated, service_role;

create or replace function public.report_sales_management(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid := public._report_org();
  v_master boolean := coalesce(public.is_master(), false);
  v_from timestamptz;
  v_to timestamptz;
  v_result jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_sales_management: p_from and p_to are required';
  end if;
  if p_to < p_from then
    raise exception 'report_sales_management: p_to is before p_from';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with b as (
    select bb.invoice_id, bb.is_return, bb.total - bb.gst as net,
           case when bb.class = 'service' then 'service' else bb.invoice_type::text end as pillar
    from public._report_invoice_base(v_org, v_from, v_to) bb
  ),
  ln as (
    select * from public._sales_mgmt_lines(v_org, v_from, v_to)
  ),
  bc as (
    select b.invoice_id, b.is_return, b.pillar, b.net,
           coalesce(sum(ln.cost_total), 0) as cost,
           case when b.pillar in ('amc', 'rent') then true
                when b.pillar = 'service' then count(ln.invoice_id) filter (where ln.cost_total is null) = 0
                else count(ln.invoice_id) > 0 and count(ln.invoice_id) filter (where ln.cost_total is null) = 0
           end as covered
    from b
    left join ln on ln.invoice_id = b.invoice_id and ln.is_return = b.is_return
    group by b.invoice_id, b.is_return, b.pillar, b.net
  ),
  tot as (
    select coalesce(sum(net), 0) as revenue,
           count(*) filter (where not is_return) as invoices,
           coalesce(sum(net) filter (where covered), 0) as cov_rev,
           coalesce(sum(cost) filter (where covered), 0) as cov_cost,
           count(*) filter (where not covered) as uncovered_bills,
           coalesce(sum(net) filter (where not covered), 0) as uncovered_rev
    from bc
  ),
  gl as (
    select g.cost
    from public.gift_logs g
    where g.org_id = v_org and g.created_at >= v_from and g.created_at < v_to
      and (g.invoice_id is null or not public._invoice_is_test(g.invoice_id))
  ),
  gift as (
    select count(*) as cnt,
           coalesce(sum(cost) filter (where cost > 0), 0) as cost,
           count(*) filter (where cost is null or cost <= 0) as missing
    from gl
  ),
  exp as (
    select coalesce(sum(e.amount), 0) as amount
    from public.expenses e
    where e.org_id = v_org and e.date >= p_from and e.date <= p_to and e.voided_at is null
      and e.category::text <> 'purchase'
  ),
  prof as (
    select t.cov_rev - t.cov_cost - g.cost as gp,
           t.cov_rev - t.cov_cost - g.cost - x.amount as np
    from tot t cross join gift g cross join exp x
  ),
  pil as (
    select k.pillar, k.ord,
           coalesce(sum(bc.net), 0) as revenue,
           count(bc.invoice_id) filter (where not bc.is_return) as bills,
           coalesce(sum(bc.net) filter (where bc.covered), 0) as cov_rev,
           coalesce(sum(bc.cost) filter (where bc.covered), 0) as cov_cost,
           count(bc.invoice_id) filter (where not bc.covered) as uncovered_bills
    from (values ('product', 1), ('spare', 2), ('service', 3), ('amc', 4), ('rent', 5)) k(pillar, ord)
    left join bc on bc.pillar = k.pillar
    group by k.pillar, k.ord
  ),
  pqty as (
    select pillar, sum(qty) as qty from ln
    where (pillar = 'product' and item_type = 'product') or (pillar = 'spare' and item_type = 'spare')
    group by pillar
  ),
  -- product lines on Product bills, by category (zero-sale categories listed too; uncategorised only when it sold)
  cl as (
    select ln.*, p.product_category_id as cat
    from ln join public.products p on p.id = ln.item_id and p.org_id = v_org
    where ln.pillar = 'product' and ln.item_type = 'product'
  ),
  ca as (
    select cat, sum(qty) as qty, sum(line_net) as revenue,
           coalesce(sum(line_net) filter (where cost_total is not null), 0) as cov_rev,
           coalesce(sum(cost_total), 0) as cov_cost,
           count(*) filter (where cost_total is null) as missing
    from cl group by cat
  ),
  cats as (
    select pc.id, pc.name, ca.qty, ca.revenue, ca.cov_rev, ca.cov_cost, ca.missing
    from public.product_categories pc
    left join ca on ca.cat = pc.id
    where pc.org_id = v_org and (pc.is_active or ca.cat is not null)
    union all
    select null, null, ca.qty, ca.revenue, ca.cov_rev, ca.cov_cost, ca.missing from ca where ca.cat is null
  ),
  prods as (
    select cl.item_id, sum(cl.qty) as qty, sum(cl.line_net) as revenue,
           count(*) filter (where cl.cost_total is null) as missing,
           coalesce(sum(cl.cost_total), 0) as cost
    from cl group by cl.item_id
  ),
  inv as (
    select coalesce(sum(i.discount), 0) as discount, count(*) filter (where i.discount > 0) as discounted_bills
    from b join public.invoices i on i.id = b.invoice_id
    where not b.is_return
  ),
  outst as (
    select i.customer_id, sum(i.total - i.amount_paid) as amt, count(*) as bills
    from public.invoices i
    where i.org_id = v_org and i.payment_status <> 'paid' and i.total - i.amount_paid > 0 and i.cancelled_at is null
      and not public.is_test_customer(i.customer_id)
    group by i.customer_id
  ),
  overdue as (
    select distinct r.customer_id from public.customer_outstanding_reminders r
    where r.org_id = v_org and r.status = 'open' and r.due_at < now()
  )
  select jsonb_build_object(
    'can_see_costs', v_master,
    'totals', (select jsonb_build_object(
        'revenue', round(t.revenue, 2),
        'invoices', t.invoices,
        'avg_invoice', case when t.invoices > 0 then round(t.revenue / t.invoices, 2) else 0 end,
        'covered_revenue', case when v_master then round(t.cov_rev, 2) end,
        'uncovered_bills', t.uncovered_bills,
        'uncovered_revenue', round(t.uncovered_rev, 2),
        'gross_profit', case when v_master then round(p.gp, 2) end,
        'gross_margin', case when v_master and t.cov_rev > 0 then round(p.gp / t.cov_rev * 100, 1) end,
        'expenses', case when v_master then round(x.amount, 2) end,
        'net_profit', case when v_master then round(p.np, 2) end,
        'net_margin', case when v_master and t.cov_rev > 0 then round(p.np / t.cov_rev * 100, 1) end)
      from tot t cross join prof p cross join exp x),
    'pillars', (select jsonb_agg(jsonb_build_object(
        'pillar', pl.pillar,
        'revenue', round(pl.revenue, 2),
        'bills', pl.bills,
        'qty', case when pl.pillar in ('product', 'spare') then coalesce(q.qty, 0) else pl.bills end,
        'uncovered_bills', pl.uncovered_bills,
        'gross_margin', case when v_master and pl.pillar in ('product', 'spare', 'service') and pl.cov_rev > 0
                             then round((pl.cov_rev - pl.cov_cost) / pl.cov_rev * 100, 1) end)
      order by pl.ord)
      from pil pl left join pqty q on q.pillar = pl.pillar),
    'categories', coalesce((select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'name', c.name,
        'qty', coalesce(c.qty, 0),
        'revenue', round(coalesce(c.revenue, 0), 2),
        'missing_cost_lines', coalesce(c.missing, 0),
        'gross_margin', case when v_master and c.cov_rev > 0 then round((c.cov_rev - c.cov_cost) / c.cov_rev * 100, 1) end)
      order by c.name nulls last)
      from cats c), '[]'::jsonb),
    'products', case when v_master then coalesce((select jsonb_agg(jsonb_build_object(
        'product_id', pr.item_id,
        'name', coalesce(p.name, '—'),
        'brand', br.name,
        'model', md.name,
        'category', pc.name,
        'qty', pr.qty,
        'revenue', round(pr.revenue, 2),
        'gross_margin', case when pr.missing = 0 and pr.revenue > 0 then round((pr.revenue - pr.cost) / pr.revenue * 100, 1) end)
      order by pr.revenue desc, p.name)
      from prods pr
      left join public.products p on p.id = pr.item_id and p.org_id = v_org
      left join public.brands br on br.id = p.brand_id and br.org_id = v_org
      left join public.models md on md.id = p.model_id and md.org_id = v_org
      left join public.product_categories pc on pc.id = p.product_category_id and pc.org_id = v_org), '[]'::jsonb) end,
    'leakage', jsonb_build_object(
      'discount', (select round(discount, 2) from inv),
      'discounted_bills', (select discounted_bills from inv),
      'gifts', (select cnt from gift),
      'gift_cost', case when v_master then (select round(cost, 2) from gift) end,
      'gifts_missing_cost', (select missing from gift),
      'returns', (public._sales_returns_summary(v_org, v_from, v_to) ->> 'count')::int,
      'return_value', (select round(coalesce(-sum(net), 0), 2) from b where is_return),
      'outstanding', case when v_master then (select round(coalesce(sum(amt), 0), 2) from outst) end,
      'outstanding_bills', case when v_master then (select coalesce(sum(bills), 0) from outst) end,
      'outstanding_customers', case when v_master then (select count(*) from outst) end,
      'overdue', case when v_master then (select round(coalesce(sum(o.amt), 0), 2) from outst o join overdue d on d.customer_id = o.customer_id) end,
      'overdue_customers', case when v_master then (select count(*) from outst o join overdue d on d.customer_id = o.customer_id) end)
  ) into v_result;
  return v_result;
end;
$$;

-- brand rows (each with its model rows) for one product category; p_category null = uncategorised products
create or replace function public.report_sales_category_drill(p_from date, p_to date, p_category uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid := public._report_org();
  v_master boolean := coalesce(public.is_master(), false);
  v_from timestamptz;
  v_to timestamptz;
  v_result jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_sales_category_drill: p_from and p_to are required';
  end if;
  if p_to < p_from then
    raise exception 'report_sales_category_drill: p_to is before p_from';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with l as (
    select ln.qty, ln.line_net, ln.cost_total, p.brand_id, p.model_id
    from public._sales_mgmt_lines(v_org, v_from, v_to) ln
    join public.products p on p.id = ln.item_id and p.org_id = v_org
    where ln.pillar = 'product' and ln.item_type = 'product'
      and p.product_category_id is not distinct from p_category
  ),
  m as (
    select brand_id, model_id, sum(qty) as qty, sum(line_net) as revenue,
           coalesce(sum(line_net) filter (where cost_total is not null), 0) as cov_rev,
           coalesce(sum(cost_total), 0) as cov_cost,
           count(*) filter (where cost_total is null) as missing
    from l group by brand_id, model_id
  ),
  bm as (
    select brand_id, sum(qty) as qty, sum(revenue) as revenue, sum(cov_rev) as cov_rev, sum(cov_cost) as cov_cost, sum(missing) as missing
    from m group by brand_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'brand_id', bm.brand_id,
      'name', br.name,
      'qty', bm.qty,
      'revenue', round(bm.revenue, 2),
      'missing_cost_lines', bm.missing,
      'gross_margin', case when v_master and bm.cov_rev > 0 then round((bm.cov_rev - bm.cov_cost) / bm.cov_rev * 100, 1) end,
      'models', (select jsonb_agg(jsonb_build_object(
          'model_id', m.model_id,
          'name', md.name,
          'qty', m.qty,
          'revenue', round(m.revenue, 2),
          'missing_cost_lines', m.missing,
          'gross_margin', case when v_master and m.cov_rev > 0 then round((m.cov_rev - m.cov_cost) / m.cov_rev * 100, 1) end)
        order by m.revenue desc, md.name)
        from m left join public.models md on md.id = m.model_id and md.org_id = v_org
        where m.brand_id is not distinct from bm.brand_id))
    order by bm.revenue desc, br.name), '[]'::jsonb)
  into v_result
  from bm left join public.brands br on br.id = bm.brand_id and br.org_id = v_org;
  return v_result;
end;
$$;

-- net revenue per month for the p_months months ending at p_as_of, this year vs the same window last year.
-- A running month counts to p_as_of on both sides (Dec 1–9 vs Dec 1–9 last year).
create or replace function public.report_sales_monthly_revenue(p_as_of date, p_months integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid := public._report_org();
  v_result jsonb;
begin
  if p_as_of is null or p_months is null or p_months < 1 or p_months > 24 then
    raise exception 'report_sales_monthly_revenue: p_as_of is required and p_months must be 1–24';
  end if;

  with w as (
    select g.i,
           (date_trunc('month', p_as_of::timestamp) - make_interval(months => g.i))::date as m_start
    from generate_series(0, p_months - 1) g(i)
  ),
  win as (
    select w.i, w.m_start,
           least((w.m_start + interval '1 month')::date - 1, p_as_of) as m_end
    from w
  ),
  v as (
    select win.i, win.m_start, win.m_end,
           (select jsonb_build_object('net', coalesce(sum(total - gst), 0), 'bills', count(*) filter (where not is_return))
              from public._report_invoice_base(v_org, public._report_ist_start(win.m_start), public._report_ist_start(win.m_end + 1))) as cur,
           (select jsonb_build_object('net', coalesce(sum(total - gst), 0), 'bills', count(*) filter (where not is_return))
              from public._report_invoice_base(v_org,
                     public._report_ist_start((win.m_start - interval '1 year')::date),
                     public._report_ist_start((win.m_end - interval '1 year')::date + 1))) as prev
    from win
  )
  select jsonb_agg(jsonb_build_object(
      'month', to_char(v.m_start, 'YYYY-MM'),
      'through', v.m_end,
      'to_date', v.m_end < (v.m_start + interval '1 month')::date - 1,
      'this_year', round((v.cur ->> 'net')::numeric, 2),
      'this_year_bills', (v.cur ->> 'bills')::int,
      'last_year', round((v.prev ->> 'net')::numeric, 2),
      'last_year_bills', (v.prev ->> 'bills')::int)
    order by v.m_start)
  into v_result
  from v;
  return v_result;
end;
$$;

revoke all on function public.report_sales_management(date, date) from public, anon;
grant execute on function public.report_sales_management(date, date) to authenticated;
revoke all on function public.report_sales_category_drill(date, date, uuid) from public, anon;
grant execute on function public.report_sales_category_drill(date, date, uuid) to authenticated;
revoke all on function public.report_sales_monthly_revenue(date, integer) from public, anon;
grant execute on function public.report_sales_monthly_revenue(date, integer) to authenticated;

commit;
