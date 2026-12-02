-- DB tests for 20270128100100_service_to_sale. Needs 20270128100000 ('converted') COMMITTED first; run in the SAME request
-- as the migration body (rehearsal) or alone after apply. Shared helpers (res/chk/mkuser/as_user/as_pg/sale) first.
-- Ends in RAISE (rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_sales uuid; v_tech_user uuid; v_tech2_user uuid; v_tech uuid; v_tech2 uuid;
  v_c uuid; v_c2 uuid; v_brand uuid; v_model uuid; v_ro uuid;
  v_t1 uuid; v_t2 uuid; v_t3 uuid; v_t4 uuid; v_inv_svc uuid; v_visit uuid;
  v_lead uuid; v_lead2 uuid; v_err text; r jsonb; v_n int; v_row service_tickets; v_l leads;
begin
  insert into organizations (name) values ('__TEST_service_to_sale') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set gst_rate = 0, discount_admin_max = 10, discount_tech_max = 10 where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_tech_user := pg_temp.mkuser('technician', v_org);
  v_tech2_user := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tech_user, true) returning id into v_tech;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tech2_user, true) returning id into v_tech2;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ s2s c1', '5551200001') returning id into v_c;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ s2s c2', '5551200002') returning id into v_c2;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000) returning id into v_ro;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 50, 'warehouse');

  -- t1: technician on an open visit; t2: assigned to tech, no visit; t3: completed with a service bill; t4: AMC-type
  insert into service_tickets (org_id, customer_id, type, status, priority, channel, name_of_complaint) values (v_org, v_c, 'paid', 'in_progress', 'normal', 'call', '__TEST_ t1') returning id into v_t1;
  insert into appointments (org_id, ticket_id, technician_id, mode, status) values (v_org, v_t1, v_tech, 'always', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_t1, v_tech, now() - interval '30 minutes') returning id into v_visit;
  insert into service_tickets (org_id, customer_id, type, status, priority, channel, name_of_complaint) values (v_org, v_c, 'paid', 'assigned', 'normal', 'call', '__TEST_ t2') returning id into v_t2;
  insert into appointments (org_id, ticket_id, technician_id, mode, status) values (v_org, v_t2, v_tech2, 'always', 'scheduled');  -- one open untimed appointment per technician
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, payment_method, payment_status, amount_paid)
  values (v_org, v_c, 'spare', 500, 0, 0, 500, 'cash', 'paid', 500) returning id into v_inv_svc;
  insert into service_tickets (org_id, customer_id, type, status, priority, channel, name_of_complaint, invoice_id) values (v_org, v_c, 'paid', 'completed', 'normal', 'call', '__TEST_ t3', v_inv_svc) returning id into v_t3;
  insert into service_tickets (org_id, customer_id, type, status, priority, channel, name_of_complaint) values (v_org, v_c2, 'amc', 'assigned', 'normal', 'call', '__TEST_ t4') returning id into v_t4;

  -- refusals
  perform pg_temp.as_user(v_tech_user);
  begin perform public.convert_ticket_to_sale(v_t2, 'customer_choice'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('technician without an open visit -> refused', v_err like '%start the visit first%', v_err);
  begin perform public.convert_ticket_to_sale(v_t1, 'cheap'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('bad reason -> refused', v_err like '%pick a reason%', v_err);
  begin perform public.convert_ticket_to_sale(v_t1, 'other', gen_random_uuid()); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('unknown product -> refused', v_err like '%product not found%', v_err);
  begin perform public.convert_ticket_to_sale(v_t3, 'other'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('technician on a ticket whose service bill exists -> refused (no open visit / bill made)', v_err like '%start the visit first%' or v_err like '%service bill is already made%', v_err);
  perform pg_temp.as_pg();
  perform pg_temp.as_user(v_tech2_user);
  begin perform public.convert_ticket_to_sale(v_t1, 'other'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('another technician can''t convert someone else''s visit', v_err like '%start the visit first%', v_err);

  -- AC1 technician converts on the open visit
  perform pg_temp.as_user(v_tech_user);
  v_lead := public.convert_ticket_to_sale(v_t1, 'repair_too_costly', v_ro, 'yes', ' wants the new model ', 'old-units/x.jpg');
  v_lead2 := public.convert_ticket_to_sale(v_t1, 'repair_too_costly', v_ro, 'yes', null, null);
  perform pg_temp.as_pg();
  select * into v_row from service_tickets where id = v_t1;
  perform pg_temp.chk('AC1 ticket Converted with reason/old unit/note/photo/lead, converted_by = technician',
    v_row.status::text = 'converted' and v_row.conversion_reason = 'repair_too_costly' and v_row.old_unit_handover = 'yes'
    and v_row.conversion_note = 'wants the new model' and v_row.old_unit_photo_path = 'old-units/x.jpg' and v_row.replacement_lead_id = v_lead
    and v_row.converted_by = v_tech_user, v_row.status::text);
  perform pg_temp.chk('AC1 open visit closed with its real minutes (~30)',
    (select timer_end is not null and actual_duration_minutes between 29 and 31 from service_visits where id = v_visit));
  perform pg_temp.chk('AC1 appointment settled as completed', (select status::text = 'completed' from appointments where ticket_id = v_t1));
  select * into v_l from leads where id = v_lead;
  perform pg_temp.chk('AC1 replacement lead: new, source field, finder = technician, visit + product + ticket linked',
    v_l.status::text = 'new' and v_l.source = 'field' and v_l.owner_id = v_tech and v_l.visit_id = v_visit and v_l.product_id = v_ro
    and v_l.qty = 1 and v_l.source_ticket_id = v_t1 and v_l.customer_id = v_c and v_l.notes like 'Replacement for service ticket % — Repair too costly. wants the new model');
  perform pg_temp.chk('AC5 repeat / offline replay returns the same lead, no duplicate',
    v_lead2 = v_lead and (select count(*) = 1 from leads where source_ticket_id = v_t1));
  perform pg_temp.chk('AC5 converted ticket is closed for the assignment engine (no open appointment left)',
    not exists (select 1 from appointments where ticket_id = v_t1 and status::text in ('scheduled', 'in_progress')));

  -- AC2 office converts a completed ticket with a bill: bill + status stay
  perform pg_temp.as_user(v_sales);
  v_lead2 := public.convert_ticket_to_sale(v_t3, 'product_too_old');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 office converts after the service bill: ticket stays completed with its bill, lead linked',
    (select status::text = 'completed' and invoice_id = v_inv_svc and replacement_lead_id = v_lead2 and converted_by = v_sales from service_tickets where id = v_t3));

  -- D2 AMC ticket: allowed, master notified
  perform pg_temp.as_user(v_sales);
  perform public.convert_ticket_to_sale(v_t4, 'customer_choice');
  perform pg_temp.as_pg();
  perform pg_temp.chk('D2 AMC ticket converts and the master is notified',
    exists (select 1 from notifications where org_id = v_org and type = 'conversion_under_cover' and ref_id = v_t4 and role::text = 'master'));

  -- AC3 Start sale from the lead -> Won, ticket shows the sale
  r := pg_temp.sale(v_sales, v_org, v_c2, jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
         'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1)), 'lead_id', v_lead));
  perform pg_temp.chk('AC3 a lead of another customer can''t be used', r ->> 'error' like '%not an open lead of this customer%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_sales, v_org, v_c, jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
         'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1)), 'lead_id', v_lead));
  perform pg_temp.chk('AC3 sale from the replacement lead: lead Won, ticket.replacement_invoice_id = the sale',
    (select status::text = 'won' from leads where id = v_lead)
    and (select replacement_invoice_id = (r ->> 'product_invoice_id')::uuid from service_tickets where id = v_t1), coalesce(r ->> 'error', ''));
  perform pg_temp.chk('AC3 finder credit kept: lead owner is still the technician', (select owner_id = v_tech from leads where id = v_lead));
  perform pg_temp.as_user(v_sales);
  begin perform public.reopen_converted_ticket(v_t1); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('sold replacement -> ticket can''t be reopened', v_err like '%already sold%', v_err);

  -- AC4 not bought: reopen needs the lead Lost; Lost notifies; reopen -> open + fresh unassigned appointment
  perform pg_temp.as_user(v_sales);
  begin perform public.reopen_converted_ticket(v_t4); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 reopen while the lead is open -> refused', v_err like '%still open%', v_err);
  update leads set status = 'lost', lost_reason = 'other' where id = (select replacement_lead_id from service_tickets where id = v_t4);
  perform pg_temp.chk('AC4 lead Lost -> ops + master notified to reopen',
    (select count(*) = 2 from notifications where org_id = v_org and type = 'replacement_lead_lost' and ref_id = v_t4));
  perform pg_temp.as_user(v_tech_user);
  begin perform public.reopen_converted_ticket(v_t4); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 a technician can''t reopen', v_err like '%office staff only%', v_err);
  perform pg_temp.as_user(v_sales);
  perform public.reopen_converted_ticket(v_t4);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 reopened: status open + a fresh unassigned appointment',
    (select status::text = 'open' from service_tickets where id = v_t4)
    and exists (select 1 from appointments where ticket_id = v_t4 and status::text = 'scheduled' and technician_id is null));
  perform pg_temp.as_user(v_sales);
  v_lead2 := public.convert_ticket_to_sale(v_t4, 'other');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 a reopened ticket can be converted again (new lead)',
    (select status::text = 'converted' and replacement_lead_id = v_lead2 from service_tickets where id = v_t4)
    and (select count(*) = 2 from leads where source_ticket_id = v_t4));

  -- closed-list fixes + security
  perform pg_temp.chk('alerts / WhatsApp bot / address delete treat converted as closed',
    (select bool_and(pg_get_functiondef(oid) like '%not in (''completed'', ''cancelled'', ''converted'')%') from pg_proc
      where pronamespace = 'public'::regnamespace and proname in ('refresh_operational_alerts', 'wa_identify_customer', 'delete_my_address')));
  perform pg_temp.chk('grants: convert/reopen for authenticated, not anon; lost trigger fn not client-callable',
    has_function_privilege('authenticated', 'public.convert_ticket_to_sale(uuid,text,uuid,text,text,text)', 'execute')
    and not has_function_privilege('anon', 'public.convert_ticket_to_sale(uuid,text,uuid,text,text,text)', 'execute')
    and not has_function_privilege('anon', 'public.reopen_converted_ticket(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._trg_replacement_lead_lost()', 'execute'));
  perform pg_temp.chk('create_sale: still one overload, anon no',
    (select count(*) = 1 and bool_and(not has_function_privilege('anon', oid, 'execute')) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'create_sale'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
