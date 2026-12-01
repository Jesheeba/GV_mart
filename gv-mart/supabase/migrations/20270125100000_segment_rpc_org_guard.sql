-- Audit 2026-12-01, item 1 (Critical): the Segment Builder read RPCs trusted a caller-supplied p_org_id.
-- audience_segment_match_count / _match_preview / _field_values are SECURITY DEFINER and granted to
-- authenticated, with no role or org check, so any signed-in user (technician, customer) could list every
-- customer's name + mobile of any org they knew the id of. Now: master of that same org only, matching
-- audience_segments' own RLS and audience_segment_send_now. Bodies are otherwise unchanged
-- (copied from 20261204230000 / 20261204240000). CREATE OR REPLACE keeps the existing grants.
-- Design: build-docs/features/audit-segment-rpc-guard.md

create or replace function public._audience_segment_assert_access(p_org_id uuid)
returns void
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.is_master() or p_org_id is distinct from public.current_org_id() then
    raise exception 'audience segment: master of this organisation required' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public._audience_segment_assert_access(uuid) from public, anon;
grant execute on function public._audience_segment_assert_access(uuid) to authenticated;

create or replace function public.audience_segment_match_count(p_org_id uuid, p_condition_tree jsonb)
returns integer
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  perform public._audience_segment_assert_access(p_org_id);
  return (select count(*)::integer from public.customers c
          where c.org_id = p_org_id and not c.is_test and public._segment_tree_match(c.id, p_org_id, p_condition_tree));
end;
$$;

create or replace function public.audience_segment_match_preview(p_org_id uuid, p_condition_tree jsonb, p_limit integer default 5)
returns table (customer_id uuid, name text, mobile text)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  perform public._audience_segment_assert_access(p_org_id);
  return query
    select c.id, c.name, c.mobile from public.customers c
    where c.org_id = p_org_id and not c.is_test and public._segment_tree_match(c.id, p_org_id, p_condition_tree)
    order by c.created_at desc
    limit least(greatest(coalesce(p_limit, 5), 0), 50);
end;
$$;

create or replace function public.audience_segment_field_values(p_org_id uuid, p_field text, p_query text default '')
returns table (value text)
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_pattern text := '%' || coalesce(p_query, '') || '%';
begin
  perform public._audience_segment_assert_access(p_org_id);

  if p_field = 'customer.city' then
    return query
      select distinct a.area from public.addresses a
      join public.customers c on c.id = a.customer_id
      where c.org_id = p_org_id and not c.is_test and a.area is not null and a.area ilike v_pattern
      order by 1 limit 20;

  elsif p_field = 'customer.tag' then
    return query
      select distinct tag from public.customers c, unnest(c.tags) tag
      where c.org_id = p_org_id and not c.is_test and tag ilike v_pattern
      order by 1 limit 20;

  elsif p_field = 'lead.status' then
    return query
      select distinct l.status::text from public.leads l
      join public.customers c on c.id = l.customer_id
      where c.org_id = p_org_id and not c.is_test and l.status::text ilike v_pattern
      order by 1 limit 20;

  elsif p_field = 'product.brand' then
    return query
      select distinct b.name from public.invoices i
      join public.invoice_items ii on ii.invoice_id = i.id and ii.item_type = 'product'
      join public.products p on p.id = ii.item_id
      join public.brands b on b.id = p.brand_id
      join public.customers c on c.id = i.customer_id
      where c.org_id = p_org_id and not c.is_test and b.name ilike v_pattern
      order by 1 limit 20;

  elsif p_field = 'product.category' then
    return query
      select distinct p.category::text from public.invoices i
      join public.invoice_items ii on ii.invoice_id = i.id and ii.item_type = 'product'
      join public.products p on p.id = ii.item_id
      join public.customers c on c.id = i.customer_id
      where c.org_id = p_org_id and not c.is_test and p.category::text ilike v_pattern
      order by 1 limit 20;

  elsif p_field = 'product.name' then
    return query
      select distinct coalesce(p.name, s.name) from public.invoices i
      join public.invoice_items ii on ii.invoice_id = i.id
      left join public.products p on p.id = ii.item_id and ii.item_type = 'product'
      left join public.spares s on s.id = ii.item_id and ii.item_type = 'spare'
      join public.customers c on c.id = i.customer_id
      where c.org_id = p_org_id and not c.is_test and coalesce(p.name, s.name) ilike v_pattern
      order by 1 limit 20;

  else
    return;
  end if;
end;
$$;
