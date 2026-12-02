-- DB tests for 20270122100000 + 20270122100100 (sale-delivery). Run in the SAME request as the migration bodies (no
-- begin/commit); ends in RAISE so everything rolls back. Throwaway __TEST_ organisation only.
-- Note: inside one transaction the new enum value 'delivery' can't be used yet ("unsafe use of new value"), so the
-- delivery-only case accepts that error here and is re-run after the enum file is applied.
create temp table res (n serial, line text);
grant all on res to public;
grant usage on sequence res_n_seq to public;
do $g$ begin execute format('alter default privileges in schema %s grant execute on functions to public', pg_my_temp_schema()::regnamespace); end $g$;
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
create function pg_temp.mkuser(p_role text, p_org uuid) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '__t_' || p_role || '_' || v || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
  insert into public.profiles (id, org_id, full_name, role, is_active) values (v, p_org, '__TEST_ ' || p_role, p_role::public.user_role, true)
    on conflict (id) do update set role = excluded.role, is_active = true, org_id = excluded.org_id;
  return v;
end $f$;
create function pg_temp.as_user(p_uid uuid) returns void language plpgsql as $f$
begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $f$;
create function pg_temp.as_pg() returns void language plpgsql as $f$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $f$;
-- create_sale as the master; returns the result or the error text as {"error": ...}
create function pg_temp.sale(p_master uuid, p_org uuid, p_cust uuid, p_cart jsonb) returns jsonb language plpgsql as $f$
declare r jsonb;
begin
  perform pg_temp.as_user(p_master);
  begin
    r := public.create_sale(p_org, p_cust, p_cart);
  exception when others then
    r := jsonb_build_object('error', sqlerrm);
  end;
  perform pg_temp.as_pg();
  return r;
end $f$;

do $t$
declare
  v_org uuid; v_master uuid; v_tech_user uuid; v_tech2_user uuid; v_tech uuid; v_tech2 uuid;
  v_c1 uuid; v_c2 uuid; v_a1 uuid; v_a2 uuid; v_a_other uuid;
  v_brand uuid; v_model uuid; v_ro uuid; v_ac uuid;
  v_tomorrow date := (now() at time zone 'Asia/Kolkata')::date + 1;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  r jsonb; v_inv invoices; v_t service_tickets; v_appt appointments; v_n integer; v_err text; v_at timestamptz; v_at2 timestamptz;
  v_base jsonb;
begin
  insert into organizations (name) values ('__TEST_sale_delivery') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set gst_rate = 18, prices_include_gst = false, discount_admin_max = 10, discount_tech_max = 10 where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_tech_user := pg_temp.mkuser('technician', v_org);
  v_tech2_user := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tech_user, true) returning id into v_tech;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tech2_user, true) returning id into v_tech2;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ deliv c1', '5550600001') returning id into v_c1;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ deliv c2', '5550600002') returning id into v_c2;
  insert into addresses (org_id, customer_id, area, is_primary) values (v_org, v_c1, '__TEST_ primary', true) returning id into v_a1;
  insert into addresses (org_id, customer_id, area, is_primary) values (v_org, v_c1, '__TEST_ second', false) returning id into v_a2;
  insert into addresses (org_id, customer_id, area, is_primary) values (v_org, v_c2, '__TEST_ other cust', true) returning id into v_a_other;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000) returning id into v_ro;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ AC', 'ac', v_brand, v_model, 20000) returning id into v_ac;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 50, 'warehouse'), (v_org, 'product', v_ac, 50, 'warehouse');

  perform pg_temp.chk('create_sale: one overload, authenticated yes, anon no',
    (select count(*) = 1 and bool_and(has_function_privilege('authenticated', oid, 'execute') and not has_function_privilege('anon', oid, 'execute'))
       from pg_proc where pronamespace = 'public'::regnamespace and proname = 'create_sale'));
  perform pg_temp.chk('grants: tech_mark_delivery_picked_up authenticated yes / anon no; assign_due_deliveries + tick not authenticated',
    has_function_privilege('authenticated', 'public.tech_mark_delivery_picked_up(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.tech_mark_delivery_picked_up(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.assign_due_deliveries(timestamptz)', 'execute')
    and not has_function_privilege('anon', 'public.assign_due_deliveries(timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.delivery_assign_cron_tick()', 'execute'));
  perform pg_temp.chk('cron job delivery-assign-due scheduled at 04:00 UTC (09:30 IST)',
    exists (select 1 from cron.job where jobname = 'delivery-assign-due' and schedule = '0 4 * * *'));

  -- AC2/AC3: RO delivered + installed, AC installation only; 5% discount, charge 500, tomorrow 10:30 at the second address
  r := pg_temp.sale(v_master, v_org, v_c1, jsonb_build_object(
    'product_items', jsonb_build_array(
      jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', false, 'installation', true, 'delivery', true),
      jsonb_build_object('item_id', v_ac, 'qty', 1, 'warranty', false, 'installation', true, 'delivery', false)),
    'spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 5, 'payment_method', 'cash',
    'customer_gst_no', ' 33aaaca1234b1z5 ',
    'delivery', jsonb_build_object('date', v_tomorrow, 'time', '10:30', 'address_id', v_a2, 'charge', 500, 'description', ' Gate 2, call first ')));
  perform pg_temp.chk('combined sale succeeds', r ? 'product_invoice_id' and not r ? 'error', coalesce(r ->> 'error', ''));
  select * into v_inv from invoices where id = (r ->> 'product_invoice_id')::uuid;
  -- subtotal 30000 + 500 = 30500; discount 5% = 1525.00; GST 18% of 28975 = 5215.50; total 34190.50
  perform pg_temp.chk('AC3 invoice: subtotal includes charge (30500)', v_inv.subtotal = 30500, v_inv.subtotal::text);
  perform pg_temp.chk('AC3 invoice: discount applies to charge (1525.00)', v_inv.discount = 1525, v_inv.discount::text);
  perform pg_temp.chk('AC3 invoice: GST applies to charge (5215.50)', v_inv.gst = 5215.50, v_inv.gst::text);
  perform pg_temp.chk('AC3 invoice: total 34190.50, fully paid, delivery_charge 500',
    v_inv.total = 34190.50 and v_inv.amount_paid = 34190.50 and v_inv.delivery_charge = 500 and v_inv.payment_status::text = 'paid',
    v_inv.total::text || ' / ' || v_inv.amount_paid::text || ' / ' || v_inv.payment_status::text);
  perform pg_temp.chk('AC6 GSTIN trimmed + upper-cased onto the bill and the customer',
    v_inv.customer_gst_no = '33AAACA1234B1Z5' and (select gst_no from customers where id = v_c1) = '33AAACA1234B1Z5');
  select * into v_t from service_tickets where id = (r ->> 'delivery_ticket_id')::uuid;
  perform pg_temp.chk('AC2 one combined ticket: type installation, includes_delivery, second address, description kept',
    v_t.type::text = 'installation' and v_t.includes_delivery and v_t.address_id = v_a2 and v_t.delivery_description = 'Gate 2, call first'
      and v_t.name_of_complaint = 'Delivery + Installation' and v_t.invoice_id = v_inv.id,
    coalesce(v_t.type::text, 'none') || ' ' || coalesce(v_t.name_of_complaint, ''));
  select * into v_appt from appointments where ticket_id = v_t.id;
  perform pg_temp.chk('AC4 future delivery: dated tomorrow 10:30 IST, unassigned, ticket open',
    v_appt.mode::text = 'datetime' and v_appt.scheduled_at = ((v_tomorrow + time '10:30') at time zone 'Asia/Kolkata')
      and v_appt.technician_id is null and v_t.status::text = 'open',
    coalesce(v_appt.scheduled_at::text, 'null'));
  select count(*) into v_n from service_tickets where invoice_id = v_inv.id and type::text = 'installation' and not includes_delivery;
  perform pg_temp.chk('installation-only AC: its own ticket, now with the PRIMARY address; no separate install ticket for the RO',
    v_n = 1 and (select address_id from service_tickets where invoice_id = v_inv.id and not includes_delivery and type::text = 'installation') = v_a1,
    v_n::text);

  v_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash');

  -- no delivery at all: unchanged behaviour, delivery_charge 0, no delivery ticket
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'installation', false))));
  perform pg_temp.chk('no delivery: invoice unchanged (10000 + 18% = 11800), charge 0, no delivery ticket',
    (select total = 11800 and delivery_charge = 0 and customer_gst_no is null from invoices where id = (r ->> 'product_invoice_id')::uuid)
      and r -> 'delivery_ticket_id' = 'null'::jsonb, coalesce(r ->> 'error', ''));

  -- AC1: charge left blank = 0
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object(
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'installation', true, 'delivery', true)),
    'delivery', jsonb_build_object('date', v_tomorrow, 'time', '09:00', 'address_id', v_a1, 'charge', '')));
  perform pg_temp.chk('AC1 blank charge = ₹0: bill = product only (11800)',
    (select total = 11800 and delivery_charge = 0 from invoices where id = (r ->> 'product_invoice_id')::uuid), coalesce(r ->> 'error', ''));

  -- today: assignment attempted now (no technician checked in -> engine leaves it open + raises its alert)
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object(
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'installation', true, 'delivery', true)),
    'delivery', jsonb_build_object('date', v_today, 'time', '00:01', 'address_id', v_a1, 'charge', 0)));
  select * into v_appt from appointments where ticket_id = (r ->> 'delivery_ticket_id')::uuid;
  perform pg_temp.chk('AC4 today, time already past: scheduled "now" (not in the past)', v_appt.scheduled_at >= now() - interval '1 minute',
    coalesce(v_appt.scheduled_at::text, coalesce(r ->> 'error', 'null')));
  perform pg_temp.chk('AC4 today: engine tried at sale (assigned, or a manual-assignment alert)',
    v_appt.technician_id is not null
    or exists (select 1 from notifications where org_id = v_org and ref_id = (r ->> 'delivery_ticket_id')::uuid));

  -- delivery-only (type delivery): blocked in this single transaction by the enum rule, re-run after apply
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object(
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ac, 'qty', 1, 'installation', false, 'delivery', true)),
    'delivery', jsonb_build_object('date', v_tomorrow, 'time', '11:00', 'address_id', v_a1, 'charge', 200)));
  perform pg_temp.chk('delivery-only: type delivery ticket (or the same-transaction enum error -> re-run after apply)',
    (r ? 'delivery_ticket_id' and (select type::text from service_tickets where id = (r ->> 'delivery_ticket_id')::uuid) = 'delivery')
    or coalesce(r ->> 'error', '') like '%unsafe use of new value%', coalesce(r ->> 'error', 'created'));

  -- AC7 refusals
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object(
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'delivery', true))));
  perform pg_temp.chk('AC7 ticked for delivery but no details -> refused', r ->> 'error' like '%delivery details are required%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object(
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'delivery', false)),
    'delivery', jsonb_build_object('date', v_tomorrow, 'time', '10:00', 'address_id', v_a1)));
  perform pg_temp.chk('AC7 details but nothing ticked -> refused', r ->> 'error' like '%no product is marked%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object(
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'delivery', true)),
    'delivery', jsonb_build_object('date', v_today - 1, 'time', '10:00', 'address_id', v_a1)));
  perform pg_temp.chk('AC7 past date -> refused', r ->> 'error' like '%is in the past%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object(
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'delivery', true)),
    'delivery', jsonb_build_object('date', v_tomorrow, 'address_id', v_a1)));
  perform pg_temp.chk('AC7 missing time -> refused', r ->> 'error' like '%date and time are required%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object(
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'delivery', true)),
    'delivery', jsonb_build_object('date', v_tomorrow, 'time', '10:00', 'address_id', v_a_other)));
  perform pg_temp.chk('AC7 another customer''s address -> refused', r ->> 'error' like '%one of this customer%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object(
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'delivery', true)),
    'delivery', jsonb_build_object('date', v_tomorrow, 'time', '10:00', 'address_id', v_a1, 'charge', -1)));
  perform pg_temp.chk('AC7 negative charge -> refused', r ->> 'error' like '%delivery charge must be%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object(
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'delivery', true)),
    'delivery', jsonb_build_object('date', v_tomorrow, 'time', '10:00', 'address_id', v_a1, 'description', repeat('x', 501))));
  perform pg_temp.chk('AC7 description over 500 chars -> refused', r ->> 'error' like '%too long%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_master, v_org, v_c1, v_base || jsonb_build_object(
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1)), 'customer_gst_no', '33AAACA1234B1Z'));
  perform pg_temp.chk('AC7 malformed GSTIN -> refused', r ->> 'error' like '%not a valid GSTIN%', coalesce(r ->> 'error', 'no error'));
  begin
    update customers set gst_no = 'BAD' where id = v_c2;
    v_err := 'no error';
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.chk('customers.gst_no format check rejects junk', v_err like '%customers_gst_no_format%', v_err);

  -- AC5 pick-up: only the assigned technician, once
  select * into v_t from service_tickets where org_id = v_org and includes_delivery and name_of_complaint = 'Delivery + Installation'
   and address_id = v_a2 limit 1;
  update appointments set technician_id = v_tech where ticket_id = v_t.id;
  update service_tickets set status = 'assigned' where id = v_t.id;
  perform pg_temp.as_user(v_master);
  begin perform public.tech_mark_delivery_picked_up(v_t.id); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 master cannot mark pick-up', v_err like '%only an active technician%', v_err);
  perform pg_temp.as_user(v_tech2_user);
  begin perform public.tech_mark_delivery_picked_up(v_t.id); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 another technician cannot mark pick-up', v_err like '%not assigned to you%', v_err);
  perform pg_temp.as_user(v_tech_user);
  v_at := public.tech_mark_delivery_picked_up(v_t.id);
  v_at2 := public.tech_mark_delivery_picked_up(v_t.id);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 assigned technician marks pick-up; second press keeps the first time',
    v_at is not null and v_at = v_at2 and (select delivery_picked_up_by from service_tickets where id = v_t.id) = v_tech_user);

  -- daily job: only today-or-earlier open unassigned deliveries are tried
  r := public.assign_due_deliveries(now());
  perform pg_temp.chk('assign_due_deliveries skips tomorrow''s deliveries (tried only today''s open ones)',
    (r ->> 'tried')::int = (select count(*) from service_tickets t join appointments a on a.ticket_id = t.id
                             where t.includes_delivery and t.status = 'open' and a.technician_id is null and a.status = 'scheduled'
                               and (a.scheduled_at at time zone 'Asia/Kolkata')::date <= v_today)
    and (r ->> 'errors')::int = 0, r::text);
  perform public.delivery_assign_cron_tick();
  perform pg_temp.chk('cron tick writes an ok heartbeat',
    (select last_status from cron_job_heartbeats where job_key = 'delivery_assign_due') = 'ok');

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
