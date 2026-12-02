-- wa-identify-org-guard (2026-12-02). definerOrgGuard (audit 2026-12-01) requires every recent SECURITY DEFINER function
-- taking p_org_id to check it against current_org_id(). wa_identify_customer (re-issued in 20270129100100 to treat
-- 'converted' tickets as closed) is EXECUTE-granted to service_role only and called by the WhatsApp webhook with the
-- service role, so the guard lets service_role through and holds everyone else to their own org. Body = live definition
-- (md5 741c2c2dfb0a30e7bb2aac8a4e2e6bcf) + that check. Same signature, grants kept.
begin;

CREATE OR REPLACE FUNCTION public.wa_identify_customer(p_org_id uuid, p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_phone text;
  v_customer customers;
  v_products jsonb;
  v_uncovered_products jsonb;
  v_open_ticket jsonb;
  v_last_service jsonb;
begin
  -- org guard (2026-12-02): the WhatsApp webhook calls this with the service role; anyone else may only ask about their own org
  if coalesce(auth.role(), '') <> 'service_role' and p_org_id is distinct from public.current_org_id() then
    raise exception 'wa_identify_customer: org mismatch';
  end if;
  v_phone := public._wa_normalize_phone(p_phone);
  if v_phone is null then
    raise exception 'wa_identify_customer: % is not a resolvable phone number', p_phone;
  end if;

  select * into v_customer from public.customers where org_id = p_org_id and mobile = v_phone limit 1;

  if v_customer.id is null then
    return jsonb_build_object('found', false, 'phone', v_phone);
  end if;

  select coalesce(jsonb_agg(x order by x.expiry_date desc), '[]'::jsonb) into v_products
  from (
    select distinct on (raw.product_id) raw.product_id, raw.product_name, raw.coverage, raw.amc_status, raw.expiry_date
    from (
      select p.id as product_id, p.name as product_name, 'amc' as coverage, ac.status as amc_status, ac.expiry_date
      from public.amc_contracts ac join public.products p on p.id = ac.product_id
      where ac.org_id = p_org_id and ac.customer_id = v_customer.id
      union all
      select p.id as product_id, p.name as product_name, 'warranty' as coverage, null as amc_status, w.expiry_date
      from public.warranties w join public.products p on p.id = w.product_id
      where w.org_id = p_org_id and w.customer_id = v_customer.id
    ) raw
    order by raw.product_id, (raw.coverage = 'amc') desc, raw.expiry_date desc
  ) x;

  select coalesce(jsonb_agg(x order by x.product_name), '[]'::jsonb) into v_uncovered_products
  from (
    select distinct p.id as product_id, p.name as product_name
    from public.invoice_items ii
    join public.invoices inv on inv.id = ii.invoice_id
    join public.products p on p.id = ii.item_id and ii.item_type = 'product'
    where inv.org_id = p_org_id and inv.customer_id = v_customer.id
      and not exists (
        select 1 from public.amc_contracts ac
        where ac.org_id = p_org_id and ac.customer_id = v_customer.id and ac.product_id = p.id
      )
  ) x;

  select to_jsonb(t) into v_open_ticket
  from (
    select id, status, name_of_complaint, type, created_at
    from public.service_tickets
    where org_id = p_org_id and customer_id = v_customer.id and status not in ('completed', 'cancelled', 'converted')
    order by created_at desc
    limit 1
  ) t;

  select to_jsonb(t) into v_last_service
  from (
    select id, name_of_complaint, type, updated_at
    from public.service_tickets
    where org_id = p_org_id and customer_id = v_customer.id and status = 'completed'
    order by updated_at desc
    limit 1
  ) t;

  return jsonb_build_object(
    'found', true,
    'customer_id', v_customer.id,
    'name', v_customer.name,
    'phone', v_phone,
    'phone_verified', v_customer.phone_verified,
    'products', v_products,
    'products_without_amc', v_uncovered_products,
    'open_ticket', v_open_ticket,
    'last_service', v_last_service
  );
end;
$function$;

commit;
