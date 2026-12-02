-- DB tests for 20270127100100_payment_modes, part 1 (runs in the SAME request as the migration, before the enum values
-- are committed — so no card/cheque rows can be written yet; part 2 = payment_modes_postapply.test.sql). Needs the shared
-- helpers (res/chk/mkuser/as_user/as_pg/sale). Ends in RAISE (rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_sales uuid; v_tech_user uuid; v_c uuid; v_brand uuid; v_model uuid; v_ro uuid;
  v_tomorrow date := (now() at time zone 'Asia/Kolkata')::date + 1;
  v_due date := (now() at time zone 'Asia/Kolkata')::date + 3;
  r jsonb; v_inv uuid; v_inv2 uuid; v_chq uuid; v_chq2 uuid; v_err text; v_n int; v_pay payments;
  v_base jsonb;
begin
  -- AC2 the field rules (what each mode needs)
  perform pg_temp.chk('AC2 card with reference + 4 digits -> ok', (select true from (select public._check_payment_details('card', 'R123', '1234')) x));
  begin perform public._check_payment_details('card', '', '1234'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 card without reference -> refused', v_err like '%machine reference%', v_err);
  begin perform public._check_payment_details('card', 'R1', '123'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 card with 3 digits -> refused', v_err like '%last 4 digits%', v_err);
  begin perform public._check_payment_details('card', 'R1', '12a4'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 card last 4 not all digits -> refused', v_err like '%last 4 digits%', v_err);
  begin perform public._check_payment_details('cheque', ' ', 'SBI'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 cheque without number -> refused', v_err like '%cheque number%', v_err);
  begin perform public._check_payment_details('cheque', '000123', ''); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 cheque without bank -> refused', v_err like '%bank name%', v_err);
  begin perform public._check_payment_details('cash', null, null); perform public._check_payment_details('transfer', 'T', 'D'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 cash / transfer unaffected', v_err = 'no error', v_err);
  begin perform public._check_payment_details('cheque', repeat('9', 61), 'SBI'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: over-long reference -> refused', v_err like '%too long%', v_err);

  -- setup
  insert into organizations (name) values ('__TEST_payment_modes') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set gst_rate = 0, discount_admin_max = 10, discount_tech_max = 10, default_accounts_owner_id = null where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_tech_user := pg_temp.mkuser('technician', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ pm c1', '5551000001') returning id into v_c;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000) returning id into v_ro;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 50, 'warehouse');
  v_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
              'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1)), 'payment_followup_date', v_tomorrow);

  -- cash sales unaffected by the new triggers
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c, v_base, null, 0, null, 0);
  perform pg_temp.as_pg();
  v_inv := (r ->> 'product_invoice_id')::uuid;
  perform pg_temp.chk('cash sale (₹0 collected) still saves', v_inv is not null);
  perform pg_temp.chk('no cheque row for a cash bill', not exists (select 1 from cheque_clearances where invoice_id = v_inv));

  -- AC5 a later transfer keeps its reference + description (was dropped)
  perform pg_temp.as_user(v_sales);
  perform public.record_additional_payment(v_org, v_inv, 4000, 'transfer', ' TXN-77 ', 'NEFT from HDFC');
  perform pg_temp.as_pg();
  select * into v_pay from payments where invoice_id = v_inv order by created_at desc limit 1;
  perform pg_temp.chk('AC5 later transfer stores reference + description', v_pay.gateway_reference = 'TXN-77' and v_pay.payment_description = 'NEFT from HDFC',
    coalesce(v_pay.gateway_reference, 'null') || ' / ' || coalesce(v_pay.payment_description, 'null'));

  -- AC3 a cheque opens a clearance row + tasks (taker + master), due +3 days
  v_chq := public._open_cheque_clearance(v_org, v_inv, null, 4000, ' 000123 ', ' SBI ', v_sales);
  perform pg_temp.chk('AC3 cheque row: pending, trimmed number/bank, taker, customer',
    (select status = 'pending' and cheque_no = '000123' and bank = 'SBI' and taken_by = v_sales and customer_id = v_c and amount = 4000 from cheque_clearances where id = v_chq));
  perform pg_temp.chk('AC3 two tasks (sales person + master), due in 3 days, open',
    (select count(*) = 2 and bool_and(due_date = v_due and status = 'open') and count(*) filter (where assignee_id = v_sales) = 1 and count(*) filter (where assignee_id = v_master) = 1
       from tasks where ref_type = 'cheque_clearance' and ref_id = v_chq));
  perform pg_temp.chk('AC3 task title names the cheque', (select bool_and(title like 'Has cheque #000123 (4000.00, SBI) cleared? — __TEST_ pm c1, bill %') from tasks where ref_type = 'cheque_clearance' and ref_id = v_chq),
    (select min(title) from tasks where ref_type = 'cheque_clearance' and ref_id = v_chq));
  perform pg_temp.chk('edge: the same bill''s billing-time cheque is never opened twice',
    public._open_cheque_clearance(v_org, v_inv, null, 4000, '000123', 'SBI', v_sales) is null);

  -- AC4 cleared
  perform pg_temp.as_user(v_tech_user);
  begin perform public.mark_cheque_cleared(v_chq); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 a technician can''t decide a cheque', v_err like '%only master or sales staff%', v_err);
  perform pg_temp.as_user(v_sales);
  perform public.mark_cheque_cleared(v_chq);
  begin perform public.mark_cheque_cleared(v_chq); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 cleared: status cleared, decided, tasks done', (select status = 'cleared' and decided_by = v_sales and decided_at is not null from cheque_clearances where id = v_chq)
    and (select bool_and(status = 'done') from tasks where ref_type = 'cheque_clearance' and ref_id = v_chq));
  perform pg_temp.chk('AC4 marking again -> refused', v_err like '%already marked cleared%', v_err);

  -- AC4 bounced: a second bill paid 6000 "by cheque" (master took it -> one task)
  perform pg_temp.as_user(v_master);
  r := public.create_sale(v_org, v_c, v_base, null, 0, null, 6000);
  perform pg_temp.as_pg();
  v_inv2 := (r ->> 'product_invoice_id')::uuid;
  v_chq2 := public._open_cheque_clearance(v_org, v_inv2, null, 6000, '555', 'ICICI', v_master);
  perform pg_temp.chk('edge: master took the cheque -> one task only', (select count(*) = 1 from tasks where ref_type = 'cheque_clearance' and ref_id = v_chq2));
  perform pg_temp.as_user(v_master);
  begin perform public.mark_cheque_bounced(v_chq2, ' ', v_tomorrow); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC4 bounce without a reason -> refused', v_err like '%reason%', v_err);
  begin perform public.mark_cheque_bounced(v_chq2, 'Insufficient funds', v_tomorrow - 2); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC4 bounce with a past follow-up date -> refused', v_err like '%follow-up date%', v_err);
  perform public.mark_cheque_bounced(v_chq2, 'Insufficient funds', v_tomorrow);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 bounced: bill back to fully due (0 paid of 10000)',
    (select amount_paid = 0 and payment_status::text = 'due' from invoices where id = v_inv2), (select amount_paid::text || ' ' || payment_status::text from invoices where id = v_inv2));
  perform pg_temp.chk('AC4 bounced: cheque bounced with reason, its task done',
    (select status = 'bounced' and bounce_reason = 'Insufficient funds' from cheque_clearances where id = v_chq2)
    and (select bool_and(status = 'done') from tasks where ref_type = 'cheque_clearance' and ref_id = v_chq2));
  perform pg_temp.chk('AC4 bounced: payment follow-up task for the balance, due the chosen date',
    exists (select 1 from tasks where ref_type = 'invoice_payment_followup' and ref_id = v_inv2 and due_date = v_tomorrow and status = 'open'
             and title like 'Collect 10000.00 from __TEST_ pm c1 — bill % (cheque #555 bounced)'));

  -- security
  perform pg_temp.chk('grants: mark_* for authenticated, not anon; internals not callable by clients',
    has_function_privilege('authenticated', 'public.mark_cheque_cleared(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.mark_cheque_cleared(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.mark_cheque_bounced(uuid,text,date)', 'execute')
    and not has_function_privilege('authenticated', 'public._open_cheque_clearance(uuid,uuid,uuid,numeric,text,text,uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._check_payment_details(text,text,text)', 'execute'));
  perform pg_temp.chk('cheque_clearances: clients can only read (no insert/update/delete)',
    has_table_privilege('authenticated', 'public.cheque_clearances', 'select')
    and not has_table_privilege('authenticated', 'public.cheque_clearances', 'insert')
    and not has_table_privilege('authenticated', 'public.cheque_clearances', 'update')
    and not has_table_privilege('anon', 'public.cheque_clearances', 'select'));
  perform pg_temp.chk('create_sale + record_additional_payment: one overload each, anon no',
    (select count(*) = 2 and bool_and(not has_function_privilege('anon', oid, 'execute')) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('create_sale', 'record_additional_payment')));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
