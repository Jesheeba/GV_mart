-- DB tests for 20270130160000_onsite_part_payment (F8). Run after the shared helpers and the migration body, in ONE request;
-- ends in RAISE (everything rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_p uuid; v_t uuid; v_c uuid; v_addr uuid; v_tk uuid; v_v uuid;
  v_res jsonb; v_err text; v_inv uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  insert into organizations (name) values ('__TEST_f8_part_payment') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_p := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p, true, 480) returning id into v_t;
  insert into customers (org_id, name) values (v_org, '__TEST_ f8 cust') returning id into v_c;
  insert into addresses (org_id, customer_id) values (v_org, v_c) returning id into v_addr;

  -- one paid job with a visit in progress
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ f8 job') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, now() - interval '1 hour', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '40 minutes') returning id into v_v;

  -- part paid without a date / with a past date -> refused, nothing billed
  perform pg_temp.as_user(v_p);
  begin
    perform public.create_service_invoice(v_org, v_v, 500, 0, '[]'::jsonb, 'cash', null, null, true, 200, '[]'::jsonb, null, true);
    v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('part paid, no follow-up date -> refused', v_err like '%follow-up date is required%', v_err);
  begin
    perform public.create_service_invoice(v_org, v_v, 500, 0, '[]'::jsonb, 'cash', null, null, true, 200, '[]'::jsonb, null, true, v_today - 1);
    v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('part paid, past date -> refused', v_err like '%is in the past%', v_err);
  perform pg_temp.chk('refusals billed nothing', not exists (select 1 from invoices where customer_id = v_c));

  -- part paid with a date -> invoice part-paid + 2 tasks (technician + master) due that date
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 500, 0, '[]'::jsonb, 'cash', null, null, true, 200, '[]'::jsonb, null, true, v_today + 3);
  perform pg_temp.as_pg();
  v_inv := (v_res ->> 'invoice_id')::uuid;
  perform pg_temp.chk('invoice records 200 of 500 paid (no GST)',
    (select amount_paid = 200 and total = 500 and payment_status <> 'paid' from invoices where id = v_inv), v_res::text);
  perform pg_temp.chk('follow-up tasks: technician + master, due in 3 days, "Collect 300.00 ..."',
    (select count(*) from tasks where ref_type = 'invoice_payment_followup' and ref_id = v_inv and due_date = v_today + 3 and title like 'Collect 300.00 from __TEST_ f8 cust%') = 2
    and exists (select 1 from tasks where ref_id = v_inv and assignee_id = v_p)
    and exists (select 1 from tasks where ref_id = v_inv and assignee_id = v_master));
  -- balance paid later -> the existing trigger closes the follow-ups
  update invoices set amount_paid = total, payment_status = 'paid' where id = v_inv;
  perform pg_temp.chk('paid in full later -> follow-up tasks closed',
    not exists (select 1 from tasks where ref_id = v_inv and ref_type = 'invoice_payment_followup' and status = 'open'));

  -- full payment: no date needed, no task (second job)
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ f8 job 2') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, now() + interval '3 hours', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '10 minutes') returning id into v_v;
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 400, 0, '[]'::jsonb, 'cash', null, null, true, null, '[]'::jsonb, null, true);
  perform pg_temp.as_pg();
  perform pg_temp.chk('fully paid (amount omitted) -> no date asked, no follow-up task',
    (select amount_paid = total from invoices where id = (v_res ->> 'invoice_id')::uuid)
    and not exists (select 1 from tasks where ref_id = (v_res ->> 'invoice_id')::uuid), v_res::text);

  -- UPI starts at 0 until the office confirms the QR payment -> never asks for a date (third job)
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ f8 job 3') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, now() + interval '6 hours', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '5 minutes') returning id into v_v;
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 300, 0, '[]'::jsonb, 'upi', null, null, true, 0, '[]'::jsonb, null, true);
  perform pg_temp.as_pg();
  perform pg_temp.chk('UPI at 0 -> no date needed, no follow-up task',
    (select amount_paid = 0 from invoices where id = (v_res ->> 'invoice_id')::uuid)
    and not exists (select 1 from tasks where ref_id = (v_res ->> 'invoice_id')::uuid), v_res::text);

  -- one function only, same grants
  perform pg_temp.chk('exactly one create_service_invoice (no ambiguous overload)', (select count(*) from pg_proc where proname = 'create_service_invoice') = 1);
  perform pg_temp.chk('grants: authenticated + service_role yes, anon no',
    has_function_privilege('authenticated', 'public.create_service_invoice(uuid,uuid,numeric,numeric,jsonb,payment_method,text,text,boolean,numeric,jsonb,boolean,boolean,date)', 'execute')
    and has_function_privilege('service_role', 'public.create_service_invoice(uuid,uuid,numeric,numeric,jsonb,payment_method,text,text,boolean,numeric,jsonb,boolean,boolean,date)', 'execute')
    and not has_function_privilege('anon', 'public.create_service_invoice(uuid,uuid,numeric,numeric,jsonb,payment_method,text,text,boolean,numeric,jsonb,boolean,boolean,date)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
