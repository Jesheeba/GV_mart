-- DB tests for 20270301100000_wa_wire_remaining_stages. Run ONLY after the migration, in the same rolled-back request.
-- Ends in an unconditional RAISE, so everything rolls back. Throwaway __TEST_ organisation only (wa_dispatch_v2 off there,
-- so outbox rows stay 'sent' as written and nothing is dispatched).
create temp table res (n serial, line text);
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
create function pg_temp.booked(p_ticket uuid) returns int language sql as $f$
  select count(*)::int from public.whatsapp_outbox where ref_id = p_ticket and template = 'milestone.booked' $f$;

do $t$
declare
  v_org uuid; v_cust uuid; v_brand uuid; v_model uuid; v_prod uuid; v_plan uuid; v_contract uuid; v_t uuid; v_ids uuid[]; n int;
  REAL constant uuid := 'b6822905-5557-4e43-a606-f26ecfd5a541';
begin
  -- ---------- shape ----------
  perform pg_temp.chk('_milestone_ticket_notify body untouched (md5 b4cd676c)',
    md5(pg_get_functiondef('public._milestone_ticket_notify()'::regprocedure)) = 'b4cd676c2a9f0314d6eeb4ef23dd5c3c');
  perform pg_temp.chk('exactly one AFTER INSERT milestone trigger, with the scheduled-visit clause',
    (select count(*) from pg_trigger where tgrelid = 'public.service_tickets'::regclass and not tgisinternal
       and tgfoid = 'public._milestone_ticket_notify()'::regprocedure and (tgtype & 4) = 4) = 1
    and pg_get_triggerdef((select oid from pg_trigger where tgrelid = 'public.service_tickets'::regclass
       and tgname = 'service_tickets_milestone_notify')) ~ 'scheduled service');
  perform pg_temp.chk('mappings real org: visit_confirm.amc -> gvm_amc_visit_confirmation (3 keys)',
    exists (select 1 from whatsapp_event_templates where org_id = REAL and event_key = 'visit_confirm.amc' and language = 'en' and is_active
            and wasi_template_name = 'gvm_amc_visit_confirmation' and param_map ?& array['customer_name','visit_number','scheduled_date']));
  perform pg_temp.chk('mappings real org: visit_confirm.warranty -> gvm_warranty_visit_confirmation (3 keys)',
    exists (select 1 from whatsapp_event_templates where org_id = REAL and event_key = 'visit_confirm.warranty' and is_active
            and wasi_template_name = 'gvm_warranty_visit_confirmation' and param_map ?& array['customer_name','visit_number','scheduled_date']));
  perform pg_temp.chk('mappings real org: warranty_missed_visit -> gvm_warranty_service_reminder',
    exists (select 1 from whatsapp_event_templates where org_id = REAL and event_key = 'warranty_missed_visit' and is_active
            and wasi_template_name = 'gvm_warranty_service_reminder' and param_map ? 'customer_name'));
  perform pg_temp.chk('mappings real org: paid_service_due -> gvm_paid_service_due_reminder (2 keys)',
    exists (select 1 from whatsapp_event_templates where org_id = REAL and event_key = 'paid_service_due' and is_active
            and wasi_template_name = 'gvm_paid_service_due_reminder' and param_map ?& array['customer_name','scheduled_date']));
  perform pg_temp.chk('existing mappings untouched (milestone.booked still gvm_complaint_registration)',
    exists (select 1 from whatsapp_event_templates where org_id = REAL and event_key = 'milestone.booked' and wasi_template_name = 'gvm_complaint_registration'));

  -- ---------- fixtures ----------
  insert into organizations (name) values ('__TEST_wa_wire') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ wa wire', '5550400002') returning id into v_cust;

  -- AC1 hand-made scheduled visits: no booked
  insert into service_tickets (org_id, customer_id, name_of_complaint, type) values (v_org, v_cust, 'AMC scheduled service 1 of 4', 'amc') returning id into v_t;
  perform pg_temp.chk('AC1 AMC scheduled visit: no booked', pg_temp.booked(v_t) = 0);
  insert into service_tickets (org_id, customer_id, name_of_complaint, type) values (v_org, v_cust, 'Warranty scheduled service 2 of 4', 'warranty') returning id into v_t;
  perform pg_temp.chk('AC1 warranty scheduled visit: no booked', pg_temp.booked(v_t) = 0);
  insert into service_tickets (org_id, customer_id, name_of_complaint, type) values (v_org, v_cust, 'Rental scheduled service', 'rental') returning id into v_t;
  perform pg_temp.chk('AC1 rental scheduled visit: no booked', pg_temp.booked(v_t) = 0);

  -- AC1 complaints still booked
  insert into service_tickets (org_id, customer_id, name_of_complaint, type) values (v_org, v_cust, 'Water leakage', 'amc') returning id into v_t;
  perform pg_temp.chk('AC1 complaint under AMC (type amc, other title): 1 booked', pg_temp.booked(v_t) = 1);
  insert into service_tickets (org_id, customer_id, name_of_complaint, type) values (v_org, v_cust, 'No water', 'warranty') returning id into v_t;
  perform pg_temp.chk('AC1 complaint under warranty: 1 booked', pg_temp.booked(v_t) = 1);
  insert into service_tickets (org_id, customer_id, name_of_complaint, type) values (v_org, v_cust, 'Taste issue', 'paid') returning id into v_t;
  perform pg_temp.chk('AC1 paid complaint: 1 booked', pg_temp.booked(v_t) = 1);
  insert into service_tickets (org_id, customer_id, name_of_complaint, type) values (v_org, v_cust, 'AMC scheduled service 1 of 4', 'paid') returning id into v_t;
  perform pg_temp.chk('AC1 the title alone does not suppress (type paid): 1 booked', pg_temp.booked(v_t) = 1);
  insert into service_tickets (org_id, customer_id, name_of_complaint, type) values (v_org, v_cust, 'AMC scheduled service 1 of 4 - leak', 'amc') returning id into v_t;
  perform pg_temp.chk('AC1 a title that only starts like a scheduled one: 1 booked', pg_temp.booked(v_t) = 1);

  -- later stages still send for a scheduled visit
  insert into service_tickets (org_id, customer_id, name_of_complaint, type) values (v_org, v_cust, 'AMC scheduled service 3 of 4', 'amc') returning id into v_t;
  update service_tickets set status = 'assigned' where id = v_t;
  update service_tickets set status = 'completed' where id = v_t;
  perform pg_temp.chk('scheduled visit: assigned + completed still queued (1 each)',
    (select count(*) from whatsapp_outbox where ref_id = v_t and template = 'milestone.assigned') = 1
    and (select count(*) from whatsapp_outbox where ref_id = v_t and template = 'milestone.completed') = 1
    and pg_temp.booked(v_t) = 0);

  -- AC1 the real sale path: _schedule_amc_visits makes 4 tickets, 0 booked
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000) returning id into v_prod;
  insert into amc_plans (org_id, name, years, price, visits_per_year) values (v_org, '__TEST_ plan', 1, 3000, 4) returning id into v_plan;
  insert into amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date)
    values (v_org, v_cust, v_prod, v_plan, current_date + 30, current_date + 395) returning id into v_contract;
  v_ids := public._schedule_amc_visits(v_org, v_cust, v_contract, v_prod, '__TEST_ plan', 4, 4, current_date + 30, current_date + 395,
                                       null, null, 'walk_in');
  select count(*) into n from whatsapp_outbox where ref_id = any(v_ids) and template = 'milestone.booked';
  -- (AMC visits were already excluded by the insert trigger's WHEN (contract_id IS NULL); regression guard)
  perform pg_temp.chk('AC1 _schedule_amc_visits: 4 visit tickets, 0 booked rows', coalesce(array_length(v_ids, 1), 0) = 4 and n = 0,
    coalesce(array_length(v_ids, 1), 0)::text || ' tickets, ' || n || ' booked');

  -- AC1 warranty visit exactly as create_sale / register_product_via_qr insert it (no contract_id: this is the real bug)
  insert into warranties (org_id, customer_id, product_id, start_date, expiry_date)
    values (v_org, v_cust, v_prod, current_date, current_date + 365) returning id into v_contract;
  insert into service_tickets (org_id, customer_id, product_id, name_of_complaint, nature_of_complaint, type, priority, status, channel, warranty_id)
    values (v_org, v_cust, v_prod, format('Warranty scheduled service %s of %s', 1, 4), 'Warranty scheduled service',
            'warranty', 'normal', 'open', 'walk_in', v_contract) returning id into v_t;
  perform pg_temp.chk('AC1 warranty visit as create_sale inserts it: no booked', pg_temp.booked(v_t) = 0);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
