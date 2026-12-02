-- sale-cancellation C3 (2026-12-02, owner): reports, accounts and incentives see a cancelled sale.
-- Refund-month accounting: the original bill keeps its month; the approval adds negative "return" rows (billed
-- -(bill - deductions), collected -refund) on its own date, so every report built on _report_invoice_base nets it there.
-- Counts never include return rows. KPI tiles + P&L get a "sales_returns" block; returned lines come off item/product
-- figures in the refund month; Outstanding on the KPI tile skips cancelled bills; technician attributed sales lose a
-- cancelled sale in its cancellation month (never below 0); a cancelled bill never qualifies a referral.
-- All bodies copied from LIVE (2026-12-02) and md5-pinned at apply. Needs 20270128100000.
begin;

drop function public._report_invoice_base(uuid, timestamptz, timestamptz);
CREATE FUNCTION public._report_invoice_base(p_org uuid, p_from_ts timestamp with time zone, p_to_ts timestamp with time zone)
 RETURNS TABLE(invoice_id uuid, class text, invoice_type invoice_type, total numeric, gst numeric, amount_paid numeric, customer_id uuid, created_at timestamp with time zone, is_return boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- sale-cancellation (2026-12-02, owner: refund month): a bill stays in its own month; an approved cancellation adds a
  -- negative row per bill on the approval date: billed -(bill - its share of the deductions), collected -(refund share).
  -- Deductions are split by amount paid; the last paisa goes to the bill paid most, so the rows add up exactly.
  with c as (
    select sc.id as cancellation_id, sc.decided_at, sc.deduction_total, sc.amount_paid as sale_paid,
           i.id as bill_id, coalesce(i.total, 0) as bill_total, coalesce(i.gst, 0) as bill_gst, coalesce(i.amount_paid, 0) as bill_paid,
           case when sc.amount_paid > 0 then round(sc.deduction_total * coalesce(i.amount_paid, 0) / sc.amount_paid, 2) else 0 end as ded_raw,
           row_number() over (partition by sc.id order by coalesce(i.amount_paid, 0) desc, i.id) as rn
    from public.sale_cancellations sc
    join public.invoices i on i.cancellation_id = sc.id
    where sc.org_id = p_org and sc.status = 'approved' and sc.decided_at >= p_from_ts and sc.decided_at < p_to_ts
  ),
  cr as (
    select c.*, c.ded_raw + case when c.rn = 1 then c.deduction_total - sum(c.ded_raw) over (partition by c.cancellation_id) else 0 end as ded
    from c
  ),
  src as (
    select i.id, i.org_id, i.type, i.customer_id, coalesce(i.total, 0) as total, coalesce(i.gst, 0) as gst,
           coalesce(i.amount_paid, 0) as amount_paid, i.created_at, false as is_return
    from public.invoices i
    where i.org_id = p_org and i.created_at >= p_from_ts and i.created_at < p_to_ts
    union all
    select i.id, i.org_id, i.type, i.customer_id,
           -(cr.bill_total - cr.ded),
           -(case when cr.bill_total > 0 then round(cr.bill_gst * (cr.bill_total - cr.ded) / cr.bill_total, 2) else 0 end),
           -greatest(cr.bill_paid - cr.ded, 0),
           cr.decided_at, true
    from cr join public.invoices i on i.id = cr.bill_id
    where cr.bill_total - cr.ded > 0
  )
  select
    s.id,
    case s.type
      when 'product' then 'sales'
      when 'amc' then 'amc'
      when 'rent' then 'rental'
      else case
        when exists (
          select 1
          from public.service_tickets t
          where t.org_id = s.org_id
            and t.invoice_id = s.id
            and exists (select 1 from public.service_visits v where v.ticket_id = t.id and v.org_id = t.org_id)
        ) then 'service'
        else 'sales'
      end
    end,
    s.type,
    s.total,
    s.gst,
    s.amount_paid,
    s.customer_id,
    s.created_at,
    s.is_return
  from src s
  where not public.is_test_customer(s.customer_id)
$function$;
revoke all on function public._report_invoice_base(uuid, timestamptz, timestamptz) from public, anon, authenticated, service_role;

-- the bill lines of the sales cancelled (approved) in a window: item reports subtract them in the refund month
create or replace function public._sales_return_lines(p_org uuid, p_from_ts timestamptz, p_to_ts timestamptz)
returns table(invoice_id uuid, item_type item_type, item_id uuid, qty integer, price numeric, discount numeric, cost numeric)
language sql stable security definer set search_path to 'public' as $$
  select ii.invoice_id, ii.item_type, ii.item_id, ii.qty, ii.price, ii.discount, ii.cost
  from public.sale_cancellations sc
  join public.invoices i on i.cancellation_id = sc.id
  join public.invoice_items ii on ii.invoice_id = i.id
  where sc.org_id = p_org and sc.status = 'approved' and sc.decided_at >= p_from_ts and sc.decided_at < p_to_ts
    and ii.item_type in ('product', 'spare')
    and not public.is_test_customer(sc.customer_id)
$$;
revoke all on function public._sales_return_lines(uuid, timestamptz, timestamptz) from public, anon, authenticated, service_role;

-- the "Sales returns" block shown on the KPI tiles and P&L for a window
create or replace function public._sales_returns_summary(p_org uuid, p_from_ts timestamptz, p_to_ts timestamptz)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object(
    'count', count(*),
    'billed_value', coalesce(sum(sc.bill_total), 0),
    'credit_total', coalesce(sum(sc.credit_total), 0),
    'credit_gst', coalesce(sum(sc.credit_gst), 0),
    'refunded', coalesce(sum(sc.refund_amount), 0),
    'deductions_kept', coalesce(sum(sc.deduction_total), 0),
    'written_off', coalesce(sum(sc.written_off), 0))
  from public.sale_cancellations sc
  where sc.org_id = p_org and sc.status = 'approved' and sc.decided_at >= p_from_ts and sc.decided_at < p_to_ts
    and not public.is_test_customer(sc.customer_id)
$$;
revoke all on function public._sales_returns_summary(uuid, timestamptz, timestamptz) from public, anon, authenticated, service_role;

-- report_kpi_tiles: live md5 e020f6913966b80cf5c03966bcbaf865
CREATE OR REPLACE FUNCTION public.report_kpi_tiles(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public._report_org();
  v_role text := public.current_role()::text;
  v_master boolean := (v_role = 'master');
  v_ops boolean := (v_role in ('master', 'operation_admin'));
  v_from timestamptz;
  v_to timestamptz;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_sales jsonb;
  v_service jsonb;
  v_money jsonb;
  v_funnel jsonb;
  v_ops_res jsonb;
  v_fb jsonb;
  v_cust jsonb;
  v_inv_total numeric;
  v_inv_gst numeric;
  v_coll_total numeric;
  v_coll_net numeric;
  v_exp_total numeric;
  v_won integer;
  v_leads integer;
  v_lifecycle jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_kpi_tiles: p_from and p_to are required';
  end if;
  if p_to < p_from then
    raise exception 'report_kpi_tiles: p_to must not be before p_from';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  if v_role in ('master', 'operation_admin', 'sales_admin') then
    with b as (
      select * from public._report_invoice_base(v_org, v_from, v_to)
    ),
    lines as (
      -- sale-cancellation: returned lines come off in the refund month
      select x.item_type, sum(x.revenue) as revenue, sum(x.qty) as qty
      from (
        select ii.item_type::text as item_type, ii.qty * ii.price - ii.discount as revenue, ii.qty
        from public.invoice_items ii
        join b on b.invoice_id = ii.invoice_id and b.class = 'sales' and not b.is_return
        where ii.org_id = v_org
        union all
        select rl.item_type::text, -(rl.qty * rl.price - rl.discount), -rl.qty
        from public._sales_return_lines(v_org, v_from, v_to) rl
      ) x
      group by x.item_type
    ),
    cls as (
      select class, count(*) filter (where not is_return) as cnt, sum(total) as total from b group by class
    )
    select jsonb_build_object(
      'invoiced', jsonb_build_object(
        'count', (select count(*) from b where not is_return),
        'total', (select coalesce(sum(total), 0) from b),
        'gst', (select coalesce(sum(gst), 0) from b),
        'net', (select coalesce(sum(total) - sum(gst), 0) from b)),
      'collected', jsonb_build_object(
        'total', (select coalesce(sum(amount_paid), 0) from b),
        'net', (select coalesce(sum(amount_paid) - round(sum(case when total <> 0 then amount_paid * gst / total else 0 end), 2), 0) from b)),
      'sales_returns', public._sales_returns_summary(v_org, v_from, v_to),
      'outstanding', (
        select jsonb_build_object(
          'amount', coalesce(sum(i.total - i.amount_paid), 0),
          'invoice_count', count(*),
          'oldest_invoice_date', min((i.created_at at time zone 'Asia/Kolkata')::date))
        from public.invoices i
        where i.org_id = v_org and i.payment_status <> 'paid' and i.total - i.amount_paid > 0 and i.cancelled_at is null
          and not public.is_test_customer(i.customer_id)),
      'streams', jsonb_build_object(
        'product', (select coalesce(sum(revenue), 0) from lines where item_type = 'product'),
        'spare_counter', (select coalesce(sum(revenue), 0) from lines where item_type = 'spare'),
        'gst_and_adjustments', (select coalesce((select total from cls where class = 'sales'), 0) - coalesce(sum(revenue), 0) from lines),
        'service', coalesce((select total from cls where class = 'service'), 0),
        'amc', coalesce((select total from cls where class = 'amc'), 0),
        'rental', coalesce((select total from cls where class = 'rental'), 0),
        'note', 'Spares used on a service visit count as Service, not as Spare.'),
      'units_sold', (select coalesce(sum(qty), 0) from lines where item_type = 'product'),
      'avg_sale_value', (select case when coalesce((select cnt from cls where class = 'sales'), 0) > 0
                                     then round((select total from cls where class = 'sales') / (select cnt from cls where class = 'sales'), 2) else 0 end)
    ) into v_sales;

    v_funnel := public.get_lead_funnel(v_from, v_to - interval '1 microsecond');
    v_leads := coalesce((v_funnel->>'total')::integer, 0);
    v_won := coalesce((v_funnel #>> '{by_status,won}')::integer, 0);
    v_cust := public.report_customer_totals(p_from, p_to);

    v_sales := v_sales || jsonb_build_object(
      'leads', jsonb_build_object(
        'new', v_leads,
        'won', v_won,
        'lost', coalesce((v_funnel #>> '{by_status,lost}')::integer, 0),
        'won_percent', case when v_leads > 0 then round(v_won * 100.0 / v_leads, 1) end),
      'repeat_buyers', jsonb_build_object(
        'buying_customers', v_cust->'buying_customers',
        'repeat_buyers', v_cust->'repeat_buyers',
        'new_buyers', v_cust->'new_buyers',
        'repeat_rate_percent', v_cust->'repeat_rate_percent'));
  end if;

  if v_ops then
    v_ops_res := public.report_ops_resolution(p_from, p_to);
    v_fb := public.report_feedback(p_from, p_to);

    -- NEW: Product Lifecycle widget counts (additive only — nothing above
    -- or below this block changes in behaviour).
    select jsonb_build_object(
      'upcoming', count(*) filter (where cps.status = 'due_soon'),
      'due', count(*) filter (where cps.status = 'due'),
      'overdue', count(*) filter (where cps.status = 'overdue'),
      'lifetime_expiring_90d', (
        select count(*) from public.customer_installed_products cip
        where cip.org_id = v_org and cip.status = 'active'
          and cip.lifetime_expiry_date is not null
          and cip.lifetime_expiry_date between v_today and v_today + 90
          and not public.is_test_customer(cip.customer_id))
    ) into v_lifecycle
    from public.customer_part_schedules cps
    join public.customer_installed_products cip on cip.id = cps.installed_product_id
    where cps.org_id = v_org and cps.status <> 'replaced_na'
      and not public.is_test_customer(cip.customer_id);

    select jsonb_build_object(
      'open_tickets', (
        select jsonb_build_object(
          'count', count(*),
          'urgent', count(*) filter (where t.priority in ('very_urgent', 'urgent')),
          'past_sla', count(*) filter (where t.sla_due_at is not null and t.sla_due_at < now()))
        from public.service_tickets t
        where t.org_id = v_org and t.status in ('open', 'assigned', 'in_progress')
          and not public.is_test_customer(t.customer_id)
          and not public._ticket_is_future_amc_visit(t.id)),
      'resolved_within_24h', jsonb_build_object(
        'resolved', v_ops_res->'resolved_within_24h',
        'completed', v_ops_res->'total_completed',
        'percent', v_ops_res->'percent',
        'sla_hours', v_ops_res->'sla_hours'),
      'rating', jsonb_build_object(
        'average', v_fb->'average_rating',
        'count', (select coalesce(sum((s->>'count')::integer), 0) from jsonb_array_elements(v_fb->'stars_distribution') s),
        'below_4_5', jsonb_array_length(coalesce(v_fb->'low_rating_entries', '[]'::jsonb))),
      'amc', jsonb_build_object(
        'active', (select count(*) from public.amc_contracts c
                    where c.org_id = v_org and c.cancelled_at is null and not public.is_test_customer(c.customer_id)
                      and c.start_date <= v_today and c.expiry_date >= v_today),
        'renewal_window', (select count(*) from public.amc_contracts c
                    where c.org_id = v_org and c.cancelled_at is null and not public.is_test_customer(c.customer_id)
                      and c.status = 'due_soon' and c.expiry_date >= v_today),
        'revenue', (select coalesce(sum(b.total), 0) from public._report_invoice_base(v_org, v_from, v_to) b where b.class = 'amc')),
      'lifecycle', coalesce(v_lifecycle, jsonb_build_object('upcoming', 0, 'due', 0, 'overdue', 0, 'lifetime_expiring_90d', 0))
    ) into v_service;
  end if;

  if v_master then
    select coalesce(sum(b.total), 0), coalesce(sum(b.gst), 0), coalesce(sum(b.amount_paid), 0),
           coalesce(sum(b.amount_paid) - round(sum(case when b.total > 0 then b.amount_paid * b.gst / b.total else 0 end), 2), 0)
      into v_inv_total, v_inv_gst, v_coll_total, v_coll_net
    from public._report_invoice_base(v_org, v_from, v_to) b;

    select coalesce(sum(amount), 0) into v_exp_total
    from public.expenses where org_id = v_org and date >= p_from and date <= p_to and voided_at is null;

    with it as (
      select qty, price, discount, cost
      from public.invoice_items
      where org_id = v_org and created_at >= v_from and created_at < v_to
        and not public._invoice_is_test(invoice_id)
    ),
    gl as (
      select cost
      from public.gift_logs
      where org_id = v_org and created_at >= v_from and created_at < v_to
        and (invoice_id is null or not public._invoice_is_test(invoice_id))
    ),
    m as (
      select (select coalesce(sum(qty * price - discount), 0) from it where cost is not null) as revenue,
             (select coalesce(sum(qty * cost), 0) from it where cost is not null) as cost,
             (select coalesce(sum(cost), 0) from gl where cost is not null) as gifts,
             (select count(*) from it where cost is null) + (select count(*) from gl where cost is null) as missing
    )
    select jsonb_build_object(
      'spend', jsonb_build_object(
        'total', v_exp_total,
        'by_category', coalesce((
          select jsonb_agg(jsonb_build_object('category', e.category, 'amount', e.amount) order by e.amount desc, e.category)
          from (select category, sum(amount) as amount from public.expenses
                where org_id = v_org and date >= p_from and date <= p_to and voided_at is null group by category) e), '[]'::jsonb),
        'operating_excl_purchase', (select coalesce(sum(amount), 0) from public.expenses
                                     where org_id = v_org and date >= p_from and date <= p_to and category <> 'purchase' and voided_at is null)),
      'cash_profit', jsonb_build_object('collected_net', v_coll_net, 'spend', v_exp_total, 'profit', v_coll_net - v_exp_total),
      'item_margin', jsonb_build_object(
        'revenue', m.revenue, 'cost', m.cost, 'gifts_cost', m.gifts,
        'profit', m.revenue - m.cost - m.gifts,
        'margin_percent', case when m.revenue > 0 then round((m.revenue - m.cost - m.gifts) / m.revenue * 100, 1) end,
        'missing_cost_count', m.missing,
        'cost_missing', m.missing > 0)
    ) into v_money
    from m;
  end if;

  return jsonb_build_object(
    'window', jsonb_build_object('from', p_from, 'to', p_to, 'today_ist', v_today),
    'role', v_role,
    'sales', v_sales,
    'service', v_service,
    'money_out', v_money);
end;
$function$;

-- report_pnl: live md5 34ee93de9406aa34e093d393f82e1234
CREATE OR REPLACE FUNCTION public.report_pnl(p_from date, p_to date)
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
    raise exception 'report_pnl: p_from and p_to are required';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with b as (
    select * from public._report_invoice_base(v_org, v_from, v_to)
  ),
  it as (
    select qty, price, discount, cost
    from public.invoice_items
    where org_id = v_org and created_at >= v_from and created_at < v_to
      and not public._invoice_is_test(invoice_id)
    union all  -- sale-cancellation: returned lines come off in the refund month
    select -rl.qty, rl.price, -rl.discount, rl.cost
    from public._sales_return_lines(v_org, v_from, v_to) rl
  ),
  gl as (
    select cost
    from public.gift_logs
    where org_id = v_org and created_at >= v_from and created_at < v_to
      and (invoice_id is null or not public._invoice_is_test(invoice_id))
  )
  select jsonb_build_object(
    'invoiced', jsonb_build_object(
      'total', (select coalesce(sum(total), 0) from b),
      'gst', (select coalesce(sum(gst), 0) from b),
      'net', (select coalesce(sum(total) - sum(gst), 0) from b)
    ),
    'collected', jsonb_build_object(
      'total', (select coalesce(sum(amount_paid), 0) from b),
      'gst', (select coalesce(round(sum(case when total <> 0 then amount_paid * gst / total else 0 end), 2), 0) from b),
      'net', (select coalesce(sum(amount_paid) - round(sum(case when total <> 0 then amount_paid * gst / total else 0 end), 2), 0) from b)
    ),
    'sales_returns', public._sales_returns_summary(v_org, v_from, v_to),
    'expenses_by_category', case when public.is_master() then coalesce((
      select jsonb_agg(jsonb_build_object('category', e.category, 'amount', e.amount) order by e.amount desc, e.category)
      from (
        select category, sum(amount) as amount
        from public.expenses
        where org_id = v_org and date >= p_from and date <= p_to and voided_at is null
        group by category
      ) e
    ), '[]'::jsonb) else '[]'::jsonb end,
    'item_profit', jsonb_build_object(
      'revenue', (select coalesce(sum(qty * price - discount), 0) from it where cost is not null),
      'cost', (select coalesce(sum(qty * cost), 0) from it where cost is not null),
      'gifts_cost', (select coalesce(sum(cost), 0) from gl where cost is not null),
      'missing_cost_count', (select count(*) from it where cost is null and qty > 0) + (select count(*) from gl where cost is null)
    )
  ) into v_result;
  return v_result;
end;
$function$;

-- report_sales_service: live md5 4ec8cd6463593dd8a5f52a12a6c0e56f
CREATE OR REPLACE FUNCTION public.report_sales_service(p_from date, p_to date)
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
    raise exception 'report_sales_service: p_from and p_to are required';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with b as (
    select * from public._report_invoice_base(v_org, v_from, v_to)
  ),
  item_qty as (
    select ii.invoice_id, sum(ii.qty)::bigint as qty
    from public.invoice_items ii
    join (select distinct b.invoice_id from b) bi on bi.invoice_id = ii.invoice_id
    where ii.org_id = v_org
    group by ii.invoice_id
  ),
  cls as (
    select b.class,
           count(*) filter (where not b.is_return) as cnt,
           coalesce(sum(case when b.is_return then -iq.qty else iq.qty end), 0) as item_qty,
           sum(b.total) as total,
           sum(b.gst) as gst,
           sum(b.amount_paid) as collected
    from b
    left join item_qty iq on iq.invoice_id = b.invoice_id
    group by b.class
  ),
  by_class as (
    select k.key,
           jsonb_build_object(
             'count', coalesce(c.cnt, 0),
             -- units sold only means something for sales; the other classes have no unit concept
             'qty', case when k.key = 'sales' then coalesce(c.item_qty, 0) else coalesce(c.cnt, 0) end,
             'total', coalesce(c.total, 0),
             'gst', coalesce(c.gst, 0),
             'net', coalesce(c.total, 0) - coalesce(c.gst, 0),
             'collected', coalesce(c.collected, 0)
           ) as obj,
           coalesce(c.total, 0) as total
    from (values ('sales'), ('service'), ('amc'), ('rental')) k(key)
    left join cls c on c.class = k.key
  ),
  -- Item 7 (Sales & Invoices tiles): the same invoice set split by what was sold.
  -- spare_counter = a spare-type invoice that is NOT a technician service invoice (class 'sales'); service invoices are their own kind.
  kind_rows as (
    select case
             when b.class = 'service' then 'service'
             when b.invoice_type = 'product' then 'product'
             when b.invoice_type = 'amc' then 'amc'
             when b.invoice_type = 'rent' then 'rental'
             when b.invoice_type = 'spare' then 'spare_counter'
           end as kind,
           count(*) filter (where not b.is_return) as cnt, sum(b.total) as total, sum(b.gst) as gst, sum(b.amount_paid) as collected
    from b
    group by 1
  ),
  by_kind as (
    select k.key,
           jsonb_build_object(
             'count', coalesce(r.cnt, 0),
             'total', coalesce(r.total, 0),
             'gst', coalesce(r.gst, 0),
             'collected', coalesce(r.collected, 0)
           ) as obj
    from (values ('product'), ('spare_counter'), ('service'), ('amc'), ('rental')) k(key)
    left join kind_rows r on r.kind = k.key
  ),
  visits as (
    select sv.technician_id, count(*) as cnt, coalesce(sum(sv.service_charge), 0) as revenue
    from public.service_visits sv
    where sv.org_id = v_org and sv.timer_start >= v_from and sv.timer_start < v_to
      and not public._visit_is_test(sv.id)
    group by sv.technician_id
  )
  select jsonb_build_object(
    'by_class', (select jsonb_object_agg(key, obj) from by_class),
    'by_kind', (select jsonb_object_agg(key, obj) from by_kind),
    'totals', jsonb_build_object(
      'count', (select count(*) from b where not is_return),
      'total', (select coalesce(sum(total), 0) from b),
      'gst', (select coalesce(sum(gst), 0) from b),
      'net', (select coalesce(sum(total) - sum(gst), 0) from b),
      'collected', (select coalesce(sum(amount_paid), 0) from b)
    ),
    'by_invoice_type', coalesce((
      select jsonb_agg(jsonb_build_object('type', t.invoice_type, 'count', t.cnt, 'total', t.total) order by t.invoice_type)
      from (select invoice_type, count(*) filter (where not is_return) as cnt, sum(total) as total from b group by invoice_type) t
    ), '[]'::jsonb),
    'service_visits', (select coalesce(sum(cnt), 0) from visits),
    'calls', (select count(*) from public.call_logs cl where cl.org_id = v_org and cl.called_at >= v_from and cl.called_at < v_to),
    'technicians', coalesce((
      select jsonb_agg(jsonb_build_object('technician_id', v.technician_id, 'name', coalesce(p.full_name, '—'), 'count', v.cnt, 'revenue', v.revenue)
                       order by v.revenue desc, coalesce(p.full_name, '—'), v.technician_id)
      from visits v
      left join public.technicians t on t.id = v.technician_id
      left join public.profiles p on p.id = t.profile_id
    ), '[]'::jsonb),
    -- average invoice value of a service call (service invoices, GST-inclusive like the tile)
    'avg_value_per_service_call', (
      select case when (obj->>'count')::numeric > 0 then round((obj->>'total')::numeric / (obj->>'count')::numeric, 2) else 0 end
      from by_class where key = 'service'
    )
  ) into v_result;
  return v_result;
end;
$function$;

-- report_top_customers: live md5 ece7834d5039f6c3521074dd77f932c2
CREATE OR REPLACE FUNCTION public.report_top_customers(p_from date, p_to date, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public._report_org();
  v_from timestamptz;
  v_to timestamptz;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_result jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_top_customers: p_from and p_to are required';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with agg as (
    select b.customer_id,
           sum(b.total) as invoiced_total,
           sum(b.amount_paid) as collected_total,
           count(*) filter (where not b.is_return) as invoice_count,
           min(b.created_at) filter (where not b.is_return) as first_purchase_at,
           max(b.created_at) filter (where not b.is_return) as last_purchase_at
    from public._report_invoice_base(v_org, v_from, v_to) b
    group by b.customer_id
    having count(*) filter (where not b.is_return) > 0 and sum(b.total) > 0
  ),
  ranked as (
    select a.*, row_number() over (order by a.invoiced_total desc, a.customer_id) as rank
    from agg a
  ),
  top as (
    select * from ranked where rank <= v_limit
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'rank', t.rank,
      'customer_id', t.customer_id,
      'name', coalesce(c.name, '—'),
      'mobile', coalesce(c.mobile, '—'),
      'profession', c.profession,
      'area', ad.area,
      'pincode', ad.pincode,
      'invoiced_total', t.invoiced_total,
      'collected_total', t.collected_total,
      'invoice_count', t.invoice_count,
      'first_purchase_at', t.first_purchase_at,
      'last_purchase_at', t.last_purchase_at
    ) order by t.rank), '[]'::jsonb)
  into v_result
  from top t
  left join public.customers c on c.id = t.customer_id and c.org_id = v_org
  left join lateral (
    select a.area, a.pincode
    from public.addresses a
    where a.customer_id = t.customer_id and a.org_id = v_org
    order by a.is_primary desc, a.created_at, a.id
    limit 1
  ) ad on true;
  return v_result;
end;
$function$;

-- report_customer_totals: live md5 90b060a1de4b2aed8a63b16e1b0dadda
CREATE OR REPLACE FUNCTION public.report_customer_totals(p_from date, p_to date)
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
    raise exception 'report_customer_totals: p_from and p_to are required';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with buyers as (
    select b.customer_id, sum(b.total) as revenue
    from public._report_invoice_base(v_org, v_from, v_to) b
    group by b.customer_id
    having count(*) filter (where not b.is_return) > 0 and sum(b.total) > 0
  ),
  flagged as (
    select y.customer_id, y.revenue,
           exists (select 1 from public.invoices i
                   where i.org_id = v_org and i.customer_id = y.customer_id and i.created_at < v_from and i.cancelled_at is null) as repeat
    from buyers y
  )
  select jsonb_build_object(
    'total_customers', (select count(*) from public.customers where org_id = v_org and not is_test),
    'new_customers', (select count(*) from public.customers where org_id = v_org and not is_test and created_at >= v_from and created_at < v_to),
    'buying_customers', (select count(*) from flagged),
    'new_buyers', (select count(*) from flagged where not repeat),
    'repeat_buyers', (select count(*) from flagged where repeat),
    'repeat_rate_percent', (select case when count(*) > 0 then round(count(*) filter (where repeat) * 100.0 / count(*), 1) end from flagged),
    'avg_revenue_per_buyer', (select case when count(*) > 0 then round(sum(revenue) / count(*), 2) else 0 end from flagged)
  ) into v_result;
  return v_result;
end;
$function$;

-- report_product_sales: live md5 c9b913edabf0d1a865ce2b3af0ae5d4f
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

  with src as (
    select ii.item_type, ii.item_id, ii.invoice_id, ii.qty, ii.price, ii.discount, ii.cost, false as is_return
    from public.invoice_items ii
    where ii.org_id = v_org
      and not public._invoice_is_test(ii.invoice_id)
      and ii.item_type in ('product', 'spare')
      and ii.created_at >= v_from and ii.created_at < v_to
    union all  -- sale-cancellation: returned lines come off in the refund month
    select rl.item_type, rl.item_id, rl.invoice_id, -rl.qty, rl.price, -rl.discount, rl.cost, true
    from public._sales_return_lines(v_org, v_from, v_to) rl
  ),
  agg as (
    select s.item_type,
           s.item_id,
           sum(s.qty)::bigint as qty,
           count(distinct s.invoice_id) filter (where not s.is_return) as invoice_count,
           sum(s.qty * s.price - s.discount) as revenue,
           bool_or(s.cost is null) as missing_cost,
           sum(s.qty * s.cost) as cost_sum
    from src s
    group by s.item_type, s.item_id
  ),
  tot as (select coalesce(sum(revenue), 0) as revenue from agg),
  rows as (
    select a.item_type,
           a.item_id,
           coalesce(p.name, s.name, '—') as name,
           p.category as category,
           pc.name as product_category,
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
    left join public.product_categories pc on pc.id = p.product_category_id and pc.org_id = v_org
    left join public.spares s on a.item_type = 'spare' and s.id = a.item_id and s.org_id = v_org
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'item_type', r.item_type,
      'item_id', r.item_id,
      'name', r.name,
      'category', r.category,
      'product_category', r.product_category,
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

-- technician_attributed_sales: live md5 0da5457d49a16e906a01b867e39a38d9
CREATE OR REPLACE FUNCTION public.technician_attributed_sales(p_org_id uuid, p_technician_id uuid, p_period date)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- sale-cancellation (owner: reverse it): a cancelled sale's subtotal comes off in the month it was cancelled.
  -- Never below 0: the incentive rule is a threshold, a negative month has nothing more to take back.
  -- A signed-in caller only ever sees their own organisation (the salary job runs with no user).
  select case when auth.uid() is not null and p_org_id is distinct from public.current_org_id() then 0 else
  greatest(0, coalesce((
  select sum(i.subtotal)
  from public.invoices i
  join public.technicians t on t.profile_id = i.sold_by
  where i.org_id = p_org_id
    and t.id = p_technician_id
    and t.org_id = p_org_id
    and not public.is_test_customer(i.customer_id)
    and i.created_at >= (date_trunc('month', p_period)::date::timestamp at time zone 'Asia/Kolkata')
    and i.created_at < ((date_trunc('month', p_period)::date + interval '1 month')::timestamp at time zone 'Asia/Kolkata')
  ), 0) - coalesce((
  select sum(i.subtotal)
  from public.invoices i
  join public.sale_cancellations sc on sc.id = i.cancellation_id and sc.status = 'approved'
  join public.technicians t on t.profile_id = i.sold_by
  where i.org_id = p_org_id
    and t.id = p_technician_id
    and t.org_id = p_org_id
    and not public.is_test_customer(i.customer_id)
    and sc.decided_at >= (date_trunc('month', p_period)::date::timestamp at time zone 'Asia/Kolkata')
    and sc.decided_at < ((date_trunc('month', p_period)::date + interval '1 month')::timestamp at time zone 'Asia/Kolkata')
  ), 0)) end::numeric(12, 2);
$function$;

-- first_qualifying_event_for_customer: live md5 1236d67fea02c9856e425062df3b9a29
CREATE OR REPLACE FUNCTION public.first_qualifying_event_for_customer(p_customer_id uuid)
 RETURNS TABLE(source text, qualifying_ref_id uuid, qualified_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select x.source, x.qualifying_ref_id, x.qualified_at
  from (
    select 'sale'::text as source, i.id as qualifying_ref_id,
           case when exists (select 1 from public.payments pay where pay.invoice_id = i.id)
                then (select max(pay.paid_at) from public.payments pay where pay.invoice_id = i.id)
                else i.created_at end as qualified_at
    from public.invoices i
    where i.customer_id = p_customer_id
      and i.payment_status = 'paid'
      and i.cancelled_at is null
      and i.sold_by is not null
      and i.type in ('product', 'spare')
    union all
    select 'service'::text, st.id,
           greatest(
             (select max(v.timer_end) from public.service_visits v where v.ticket_id = st.id and v.timer_end is not null),
             case when exists (select 1 from public.payments pay where pay.invoice_id = st.invoice_id)
                  then (select max(pay.paid_at) from public.payments pay where pay.invoice_id = st.invoice_id)
                  else i2.created_at end
           )
    from public.service_tickets st
    join public.invoices i2 on i2.id = st.invoice_id
    where st.customer_id = p_customer_id
      and st.status = 'completed'
      and st.invoice_id is not null
      and i2.payment_status = 'paid'
    union all
    select 'amc'::text, ac.id, ac.created_at
    from public.amc_contracts ac
    where ac.customer_id = p_customer_id
  ) x
  order by x.qualified_at asc
  limit 1
$function$;

-- customer_has_qualifying_history: live md5 8c37379407d5f56bea569569621fd1e8
CREATE OR REPLACE FUNCTION public.customer_has_qualifying_history(p_customer_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.invoices i
    where i.customer_id = p_customer_id and i.payment_status = 'paid' and i.cancelled_at is null
      and i.sold_by is not null and i.type in ('product', 'spare')
  )
  or exists (
    select 1 from public.service_tickets st
    join public.invoices i2 on i2.id = st.invoice_id
    where st.customer_id = p_customer_id and st.status = 'completed' and i2.payment_status = 'paid'
  )
  or exists (
    select 1 from public.amc_contracts ac where ac.customer_id = p_customer_id
  )
$function$;

-- _maybe_award_customer_referral: live md5 a368bc9e979cf75c8719b4818fd49fec
CREATE OR REPLACE FUNCTION public._maybe_award_customer_referral(p_customer_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid;
  v_referrer uuid;
  v_name text;
  v_enabled boolean;
  v_points integer;
begin
  select c.org_id, c.referred_by_customer_id, c.name into v_org, v_referrer, v_name
  from public.customers c where c.id = p_customer_id;
  if v_referrer is null then
    return;
  end if;

  select s.customer_referral_points_enabled, s.customer_referral_points into v_enabled, v_points
  from public.settings s where s.org_id = v_org;
  if not coalesce(v_enabled, false) or coalesce(v_points, 0) <= 0 then
    return;
  end if;

  if not exists (select 1 from public.invoices i where i.customer_id = p_customer_id and i.payment_status = 'paid' and i.cancelled_at is null) then
    return;
  end if;

  insert into public.referral_points (org_id, customer_id, points, reason, ref_id, source)
  values (v_org, v_referrer, v_points, format('Referral: %s', v_name), p_customer_id, 'customer_referral')
  on conflict (ref_id) where source = 'customer_referral' do nothing;
end;
$function$;

notify pgrst, 'reload schema';
commit;
