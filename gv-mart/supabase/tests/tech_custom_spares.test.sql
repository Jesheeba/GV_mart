-- DB tests for 20270218100000_tech_custom_spares (build-docs/features/tech-adhoc-spares.md; AC numbers match it).
-- Run after the shared helpers and the migration body, in ONE request; ends in RAISE (everything rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_p uuid; v_t uuid; v_c uuid; v_addr uuid; v_tk uuid; v_v uuid; v_sp uuid;
  v_res jsonb; v_err text; v_inv uuid; v_n int;
  v_bad jsonb;
begin
  insert into organizations (name) values ('__TEST_custom_spares') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_p := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p, true, 480) returning id into v_t;
  insert into customers (org_id, name) values (v_org, '__TEST_ cs cust') returning id into v_c;
  insert into addresses (org_id, customer_id) values (v_org, v_c) returning id into v_addr;
  -- one catalog spare with warehouse stock, to prove catalog lines still behave as before alongside custom ones
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ cs catalog filter', 200, 120) returning id into v_sp;
  insert into inventory (org_id, item_type, item_id, location, stock_qty) values (v_org, 'spare', v_sp, 'warehouse', 5);

  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ cs job') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, now() - interval '1 hour', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '40 minutes') returning id into v_v;

  -- AC4: every bad line is refused and nothing is billed or created
  foreach v_bad in array array[
    '[{"name":"  ","qty":1,"price":10}]', '[{"qty":1,"price":10}]', ('[{"name":"' || repeat('x', 81) || '","qty":1,"price":10}]'),
    '[{"name":"Pump","qty":0,"price":10}]', '[{"name":"Pump","qty":1000,"price":10}]', '[{"name":"Pump","price":10}]',
    '[{"name":"Pump","qty":1,"price":-1}]', '[{"name":"Pump","qty":1,"price":100000.01}]', '[{"name":"Pump","qty":1,"price":1.005}]',
    '[{"name":"Pump","qty":1}]', '{"name":"Pump","qty":1,"price":10}'
  ]::jsonb[]
  loop
    perform pg_temp.as_user(v_p);
    begin
      perform public.create_service_invoice(v_org, v_v, 300, 0, '[]'::jsonb, 'cash', null, null, true, null, '[]'::jsonb, null, true, null, v_bad);
      v_err := 'no error';
    exception when others then v_err := sqlerrm; end;
    perform pg_temp.as_pg();
    perform pg_temp.chk('AC4 refused: ' || left(v_bad::text, 60), v_err like 'create_service_invoice:%', v_err);
  end loop;
  perform pg_temp.chk('AC4 refusals billed and created nothing',
    not exists (select 1 from invoices where customer_id = v_c) and not exists (select 1 from spares where org_id = v_org and added_by_technician is not null));

  -- AC1 + AC3 + AC5: service 300 + catalog 200 x1 + custom 450 x2 + custom 0 x1, 5% discount (org default max), no GST -> subtotal 1400
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 300, 5, jsonb_build_array(jsonb_build_object('spare_id', v_sp, 'qty', 1)), 'cash', null, null, true, null,
    '[]'::jsonb, null, true, null, '[{"name":"  Pressure switch 24V ","qty":2,"price":450},{"name":"Goodwill clip","qty":1,"price":0}]'::jsonb);
  perform pg_temp.as_pg();
  v_inv := (v_res ->> 'invoice_id')::uuid;
  perform pg_temp.chk('AC1 invoice total includes the technician''s prices (1400 - 5% = 1330, no GST)',
    (select subtotal = 1400 and discount = 70 and total = 1330 from invoices where id = v_inv), v_res::text);
  perform pg_temp.chk('AC1 hidden spares rows: trimmed name, typed price, inactive, flagged with the technician',
    (select count(*) from spares where org_id = v_org and added_by_technician = v_t and not is_active
       and ((name = 'Pressure switch 24V' and price = 450) or (name = 'Goodwill clip' and price = 0))) = 2);
  perform pg_temp.chk('AC1 invoice lines: 3 spare lines, custom ones at typed price with line discount and null cost',
    (select count(*) from invoice_items where invoice_id = v_inv and item_type = 'spare') = 3
    and exists (select 1 from invoice_items ii join spares s on s.id = ii.item_id
                where ii.invoice_id = v_inv and s.name = 'Pressure switch 24V' and ii.qty = 2 and ii.price = 450 and ii.discount = 45 and ii.cost is null));
  perform pg_temp.chk('AC1 spares-used rows for the visit (3)', (select count(*) from service_spares_used where visit_id = v_v) = 3);
  perform pg_temp.chk('AC3 catalog spare still taken from stock (5 -> 4), custom spares never touch stock',
    (select stock_qty from inventory where org_id = v_org and item_id = v_sp and location = 'warehouse') = 4
    and (select count(*) from inventory_movements where org_id = v_org) = 1
    and not exists (select 1 from inventory i join spares s on s.id = i.item_id where s.added_by_technician is not null and s.org_id = v_org));
  -- 20270311100000: the per-bill operation_admin-only custom-spare alert became ONE 'spare_not_own_stock' alert per
  -- bill for operation_admin AND master, listing every line not from his own stock (here the warehouse catalogue spare
  -- and both typed spares).
  select count(*) into v_n from notifications where org_id = v_org and type = 'spare_not_own_stock';
  perform pg_temp.chk('AC5 one notification per role (operation_admin + master) naming the typed lines, prices and customer',
    v_n = 2
    and (select count(*) from notifications where org_id = v_org and type = 'spare_not_own_stock' and ref_id = v_tk
           and role in ('operation_admin', 'master')
           and body like '%to __TEST_ cs cust%'
           and body like '%2 x Pressure switch 24V at Rs 450.00 (not in inventory)%'
           and body like '%1 x Goodwill clip at Rs 0.00 (not in inventory)%') = 2,
    (select string_agg(body, ' | ') from notifications where org_id = v_org and type = 'spare_not_own_stock'));
  perform pg_temp.chk('AC5 master can read the line names through the invoice (RLS: spares_select_org)',
    (select count(*) from invoice_items ii join spares s on s.id = ii.item_id where ii.invoice_id = v_inv and s.added_by_technician is not null) = 2);

  -- free (not chargeable) visit: service charge and covered catalog spares are 0, the custom spare is still billed
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ cs job 2') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, now() + interval '3 hours', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '10 minutes') returning id into v_v;
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 500, 0, '[]'::jsonb, 'cash', null, null, false, null, '[]'::jsonb, null, true, null,
    '[{"name":"Tap","qty":1,"price":150}]'::jsonb);
  perform pg_temp.as_pg();
  perform pg_temp.chk('free visit: service charge dropped, spare not in inventory billed (total 150)',
    (select total = 150 from invoices where id = (v_res ->> 'invoice_id')::uuid), v_res::text);

  -- AC7: a call without p_custom_spares (older app / queued job) works exactly as before, no notification
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ cs job 3') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, now() + interval '6 hours', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '5 minutes') returning id into v_v;
  select count(*) into v_n from notifications where org_id = v_org and type = 'spare_not_own_stock';
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 400, 0, '[]'::jsonb, 'cash', null, null, true, null, '[]'::jsonb, null, true);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC7 old 13-arg call still bills (400) and adds no notification',
    (select total = 400 from invoices where id = (v_res ->> 'invoice_id')::uuid)
    and (select count(*) from notifications where org_id = v_org and type = 'spare_not_own_stock') = v_n, v_res::text);
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 400, 0, '[]'::jsonb, 'cash', null, null, true, null, '[]'::jsonb, null, true, null, '[{"name":"Replay","qty":1,"price":5}]'::jsonb);
  perform pg_temp.as_pg();
  perform pg_temp.chk('replay of a completed visit returns the existing bill and creates no spare row',
    (v_res ->> 'already_completed')::boolean and not exists (select 1 from spares where org_id = v_org and name = 'Replay'), v_res::text);

  -- one function only, same grants
  perform pg_temp.chk('exactly one create_service_invoice (no ambiguous overload)', (select count(*) from pg_proc where proname = 'create_service_invoice') = 1);
  perform pg_temp.chk('grants: authenticated + service_role yes, anon no',
    has_function_privilege('authenticated', 'public.create_service_invoice(uuid,uuid,numeric,numeric,jsonb,payment_method,text,text,boolean,numeric,jsonb,boolean,boolean,date,jsonb)', 'execute')
    and has_function_privilege('service_role', 'public.create_service_invoice(uuid,uuid,numeric,numeric,jsonb,payment_method,text,text,boolean,numeric,jsonb,boolean,boolean,date,jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.create_service_invoice(uuid,uuid,numeric,numeric,jsonb,payment_method,text,text,boolean,numeric,jsonb,boolean,boolean,date,jsonb)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
