-- 20270302100000 technician-unsent-work-report (build-docs/features/technician-unsent-work-report.md)
-- The office could not see work that was still queued on a technician's phone (21 Dec: spares + service charges never
-- reached the bill). The phone now reports jobs it could not send (refused by the server, or failing 30+ min) and
-- staff get one notification with the figures. New function only; nothing existing changes.

create or replace function public.report_technician_unsent_work(p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_tech uuid := public.current_technician_id();
  v_org uuid := public.current_org_id();
  v_name text;
  v_title text;
  v_lines text[] := '{}';
  v_first_ticket uuid;
  v_body text;
  v_item jsonb;
  v_ticket service_tickets;
  v_visit_id uuid;
  v_ticket_id uuid;
  v_line text;
  v_inserted int := 0;
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  c_num constant text := '^\d{1,9}(\.\d{1,2})?$';
begin
  if v_tech is null or v_org is null then
    raise exception 'report_technician_unsent_work: only a technician may report';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    return jsonb_build_object('notified', false, 'reason', 'nothing to report');
  end if;
  if jsonb_array_length(p_items) > 50 then
    raise exception 'report_technician_unsent_work: at most 50 items';
  end if;

  select coalesce(nullif(btrim(p.full_name), ''), 'A technician') into v_name
  from technicians t join profiles p on p.id = t.profile_id where t.id = v_tech;
  v_title := left('Work not reaching the office: ' || v_name, 200);

  -- One report per technician per 15 minutes at most.
  if exists (select 1 from notifications n where n.org_id = v_org and n.type = 'technician_unsent_work'
             and n.title = v_title and n.created_at > now() - interval '15 minutes') then
    return jsonb_build_object('notified', false, 'reason', 'reported recently');
  end if;

  for v_item in select value from jsonb_array_elements(p_items) limit 20 loop
    v_visit_id := case when v_item->>'visit_id' ~ c_uuid then (v_item->>'visit_id')::uuid end;
    v_ticket_id := case when v_item->>'ticket_id' ~ c_uuid then (v_item->>'ticket_id')::uuid end;
    if v_ticket_id is null and v_visit_id is not null then
      select ticket_id into v_ticket_id from service_visits where id = v_visit_id and org_id = v_org;
    end if;
    v_ticket := null;
    if v_ticket_id is not null then
      select * into v_ticket from service_tickets where id = v_ticket_id and org_id = v_org;
    end if;
    v_first_ticket := coalesce(v_first_ticket, v_ticket.id);

    v_line := format('%s%s: %s not sent (%s tries)%s',
      case when v_ticket.id is not null then format('ticket #%s ', coalesce(v_ticket.ticket_no::text, left(v_ticket.id::text, 8))) else '' end,
      coalesce((select c.name from customers c where c.id = v_ticket.customer_id), 'unknown job'),
      case left(v_item->>'kind', 40)
        when 'service_visit.start' then 'visit start'
        when 'service_visit.arrive' then 'visit details'
        when 'service_visit.image' then 'photo'
        when 'sop_step.complete' then 'checklist step'
        when 'ro_checklist.save' then 'RO checklist'
        when 'service_invoice.create' then 'BILL'
        else coalesce(left(v_item->>'kind', 40), 'item') end,
      case when v_item->>'attempts' ~ '^\d{1,6}$' then v_item->>'attempts' else '?' end,
      coalesce(', error: ' || left(nullif(btrim(v_item->>'last_error'), ''), 160), ''));

    if v_item->>'kind' = 'service_invoice.create' then
      v_line := v_line || format(' — service Rs %s%s%s%s',
        case when v_item->>'service_charge' ~ c_num then v_item->>'service_charge' else '?' end,
        coalesce('; spares: ' || (
          select string_agg(format('%s x %s', coalesce(sp.name, 'unknown spare'),
                   case when s->>'qty' ~ '^\d{1,6}$' then s->>'qty' else '?' end), ', ')
          from (select value s from jsonb_array_elements(case when jsonb_typeof(v_item->'spares') = 'array' then v_item->'spares' else '[]' end) limit 60) x
          left join spares sp on sp.id = case when s->>'spare_id' ~ c_uuid then (s->>'spare_id')::uuid end and sp.org_id = v_org), ''),
        coalesce('; spares not in inventory: ' || (
          select string_agg(format('%s x %s at Rs %s', left(btrim(c->>'name'), 80),
                   case when c->>'qty' ~ '^\d{1,6}$' then c->>'qty' else '?' end,
                   case when c->>'price' ~ c_num then c->>'price' else '?' end), ', ')
          from (select value c from jsonb_array_elements(case when jsonb_typeof(v_item->'custom_spares') = 'array' then v_item->'custom_spares' else '[]' end) limit 30) y), ''),
        format('; payment %s%s', coalesce(left(v_item->>'payment_method', 20), '?'),
          case when v_item->>'amount_paid' ~ c_num then ', paid Rs ' || (v_item->>'amount_paid') else '' end));
    end if;
    v_lines := v_lines || v_line;
  end loop;

  v_body := left(format('%s''s phone holds %s item(s) it could not send to the office. Ask them to open the app with mobile data on; if it still fails, enter these by hand. %s',
    v_name, jsonb_array_length(p_items), array_to_string(v_lines, ' | ')), 4000);

  -- The same list again (nothing changed on the phone) is not repeated within a day.
  if exists (select 1 from notifications n where n.org_id = v_org and n.type = 'technician_unsent_work'
             and n.body = v_body and n.created_at > now() - interval '24 hours') then
    return jsonb_build_object('notified', false, 'reason', 'same report already sent');
  end if;

  insert into notifications (org_id, role, type, title, body, ref_id)
  select v_org, r.role::user_role, 'technician_unsent_work', v_title, v_body, v_first_ticket
  from (values ('operation_admin'), ('master')) r(role);
  get diagnostics v_inserted = row_count;
  return jsonb_build_object('notified', v_inserted > 0, 'items', jsonb_array_length(p_items));
end;
$function$;

revoke all on function public.report_technician_unsent_work(jsonb) from public, anon;
grant execute on function public.report_technician_unsent_work(jsonb) to authenticated, service_role;
