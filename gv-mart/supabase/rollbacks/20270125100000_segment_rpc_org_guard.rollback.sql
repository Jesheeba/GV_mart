-- ROLLBACK for 20270125100000_segment_rpc_org_guard.sql.
-- WARNING: this RESTORES THE VULNERABLE versions (any signed-in user can list every customer's name + mobile).
-- Never a routine undo. If it is ever run, close the hole another way the same day.
create or replace function public.audience_segment_match_count(p_org_id uuid, p_condition_tree jsonb)
returns integer
language sql stable security definer set search_path to 'public'
as $$
  select count(*)::integer from public.customers c
  where c.org_id = p_org_id and not c.is_test and public._segment_tree_match(c.id, p_org_id, p_condition_tree);
$$;

create or replace function public.audience_segment_match_preview(p_org_id uuid, p_condition_tree jsonb, p_limit integer default 5)
returns table (customer_id uuid, name text, mobile text)
language sql stable security definer set search_path to 'public'
as $$
  select c.id, c.name, c.mobile from public.customers c
  where c.org_id = p_org_id and not c.is_test and public._segment_tree_match(c.id, p_org_id, p_condition_tree)
  order by c.created_at desc
  limit p_limit;
$$;

create or replace function public.audience_segment_field_values(p_org_id uuid, p_field text, p_query text default '')
returns table (value text)
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_pattern text := '%' || coalesce(p_query, '') || '%';
begin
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

drop function if exists public._audience_segment_assert_access(uuid);
