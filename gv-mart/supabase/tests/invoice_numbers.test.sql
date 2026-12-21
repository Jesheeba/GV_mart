-- DB tests for 20270222100100_invoice_numbers (build-docs/features/invoice-numbers.md; AC numbers match it).
-- Order in ONE request: rehearsal helpers (res/chk/mkuser/as_user/as_pg/sale) -> invoice_numbers.pre.sql -> migration
-- -> this. Needs 20270222100000 (doc_counters) live. Ends in RAISE, so everything rolls back.
do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_sales uuid; v_c uuid; v_ct uuid; v_c2 uuid; v_ro uuid; v_brand uuid; v_model uuid;
  v_a uuid; v_b uuid; v_x uuid; v_fy text; v_n int; v_err text; r jsonb;
begin
  -- AC2 backfill of real data
  perform pg_temp.chk('AC2 no bill without a number', not exists (select 1 from invoices where invoice_fy is null or invoice_seq is null or invoice_no is null));
  perform pg_temp.chk('AC2 year = financial year of created_at (IST), TEST for test customers',
    not exists (select 1 from invoices i join customers c on c.id = i.customer_id
                where i.invoice_fy <> case when c.is_test then 'TEST' else public._fy_label(i.created_at) end));
  perform pg_temp.chk('AC2 numbers = creation order per org and year, 1..N with no gaps',
    not exists (select 1 from (select invoice_seq, row_number() over (partition by org_id, invoice_fy order by created_at, id) rn from invoices) s where s.invoice_seq <> s.rn));
  perform pg_temp.chk('AC2 counter = highest number per org and year',
    not exists (select 1 from (select org_id, invoice_fy, max(invoice_seq) mx from invoices group by org_id, invoice_fy) m
                left join doc_counters c on c.org_id = m.org_id and c.kind = 'invoice' and c.period = m.invoice_fy
                where c.last_no is distinct from m.mx));
  perform pg_temp.chk('AC2 backfill wrote no audit / WhatsApp rows, changed no totals, left updated_at alone',
    (select audit_n from pre_inv_counts) = (select count(*) from audit_log where table_name = 'invoices')
    and (select outbox_n from pre_inv_counts) = (select count(*) from whatsapp_outbox)
    and (select max_updated from pre_inv_counts) is not distinct from (select max(updated_at) from invoices)
    and (select invoices_n from pre_inv_counts) = (select count(*) from invoices)
    and (select total_sum from pre_inv_counts) = (select coalesce(sum(total), 0) from invoices));
  perform pg_temp.chk('AC2 every old invoices trigger back in its previous enabled state',
    not exists (select 1 from pre_inv_trg p left join pg_trigger t on t.tgrelid = 'public.invoices'::regclass and t.tgname = p.tgname
                where t.tgenabled::text is distinct from p.tgenabled));
  perform pg_temp.chk('AC6 longest real number <= 16 characters', coalesce((select max(length(invoice_no)) from invoices), 0) <= 16);

  -- financial year boundary in IST
  perform pg_temp.chk('FY: 23:59:59 IST 31 Mar 2026 -> 2025-26', public._fy_label('2026-03-31 18:29:59+00') = '2025-26');
  perform pg_temp.chk('FY: 00:00 IST 1 Apr 2026 -> 2026-27', public._fy_label('2026-03-31 18:30:00+00') = '2026-27');
  perform pg_temp.chk('FY: century wrap 2099-00 / 1999-00', public._fy_label('2099-06-01 00:00+00') = '2099-00' and public._fy_label('2000-01-01 00:00+00') = '1999-00');

  insert into organizations (name) values ('__TEST_invoice_no') returning id into v_org;
  insert into organizations (name) values ('__TEST_invoice_no_2') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  update settings set gst_rate = 18, prices_include_gst = false where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ in c1', '5551400301') returning id into v_c;
  insert into customers (org_id, name, mobile, is_test) values (v_org, '__TEST_ in test cust', '5551400302', true) returning id into v_ct;
  insert into customers (org_id, name, mobile) values (v_org2, '__TEST_ in c2', '5551400303') returning id into v_c2;
  v_fy := public._fy_label(now());

  -- AC1 first bills of a new org: <fy>/1, /2; values sent in are ignored (AC4)
  insert into invoices (org_id, customer_id, type) values (v_org, v_c, 'spare') returning id into v_a;
  insert into invoices (org_id, customer_id, type, invoice_fy, invoice_seq) values (v_org, v_c, 'spare', '1999-00', 999) returning id into v_b;
  perform pg_temp.chk('AC1 new org starts at <fy>/1, next is /2',
    (select invoice_no from invoices where id = v_a) = v_fy || '/1' and (select invoice_no from invoices where id = v_b) = v_fy || '/2',
    (select string_agg(invoice_no, ',') from invoices where org_id = v_org));
  perform pg_temp.chk('AC4 invoice_fy / invoice_seq sent in the insert are ignored', (select invoice_seq from invoices where id = v_b) = 2);

  -- AC1 other org has its own series; test customer -> TEST series; a bill dated last year -> last year's series
  insert into invoices (org_id, customer_id, type) values (v_org2, v_c2, 'spare') returning id into v_x;
  perform pg_temp.chk('AC1 each org has its own series', (select invoice_no from invoices where id = v_x) = v_fy || '/1');
  insert into invoices (org_id, customer_id, type) values (v_org, v_ct, 'spare') returning id into v_x;
  perform pg_temp.chk('test customer bill -> TEST/1, real series untouched',
    (select invoice_no from invoices where id = v_x) = 'TEST/1'
    and (select last_no from doc_counters where org_id = v_org and kind = 'invoice' and period = v_fy) = 2);
  insert into invoices (org_id, customer_id, type, created_at) values (v_org, v_c, 'spare', '2026-03-31 20:00+05:30') returning id into v_x;
  perform pg_temp.chk('AC1 bill dated 31 Mar 2026 IST -> 2025-26/1', (select invoice_no from invoices where id = v_x) = '2025-26/1');

  -- AC1 real creator: create_sale as master
  insert into brands (org_id, name, category) values (v_org, '__TEST_ in brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ in model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ in RO', 'ro', v_brand, v_model, 1000) returning id into v_ro;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 10, 'warehouse');
  r := pg_temp.sale(v_master, v_org, v_c, jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
         'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', false))));
  perform pg_temp.chk('AC1 create_sale bill gets the next number (<fy>/3)',
    (select invoice_no from invoices where id = (r ->> 'product_invoice_id')::uuid) = v_fy || '/3', r::text);

  -- AC3 a failed insert leaves no gap
  begin
    insert into invoices (org_id, customer_id, type) values (v_org, v_c, 'spare');
    raise exception 'force rollback';
  exception when others then null;
  end;
  insert into invoices (org_id, customer_id, type) values (v_org, v_c, 'spare') returning id into v_x;
  perform pg_temp.chk('AC3 rolled-back bill leaves no gap (next is /4)', (select invoice_no from invoices where id = v_x) = v_fy || '/4');

  -- AC4 the number can't be changed; other columns still can; app roles still can't write invoices
  begin
    update invoices set invoice_seq = 50 where id = v_a; v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.chk('AC4 changing invoice_seq refused', v_err like '%cannot be changed%', coalesce(v_err, 'no error'));
  begin
    update invoices set invoice_fy = '2030-31' where id = v_a; v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.chk('AC4 changing invoice_fy refused', v_err like '%cannot be changed%' and (select invoice_no from invoices where id = v_a) = v_fy || '/1', coalesce(v_err, 'no error'));
  begin
    update invoices set invoice_no = 'X/1' where id = v_a; v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.chk('AC4 invoice_no (generated) cannot be written', v_err is not null, coalesce(v_err, 'no error'));
  update invoices set payment_status = 'paid' where id = v_a;
  perform pg_temp.chk('AC4 other updates still work', (select payment_status::text from invoices where id = v_a) = 'paid');
  perform pg_temp.as_user(v_sales);
  begin
    insert into invoices (org_id, customer_id, type) values (v_org, v_c, 'spare'); v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 sales staff still cannot insert invoices directly; counter unchanged',
    v_err is not null and (select last_no from doc_counters where org_id = v_org and kind = 'invoice' and period = v_fy) = 4, coalesce(v_err, 'no error'));
  perform pg_temp.chk('AC4 duplicate number refused by unique key',
    exists (select 1 from pg_constraint where conname = 'invoices_org_fy_seq_key' and contype = 'u'));

  -- grants
  perform pg_temp.chk('anon/authenticated cannot call _fy_label / _invoice_assign_no',
    not has_function_privilege('anon', 'public._fy_label(timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public._fy_label(timestamptz)', 'execute')
    and not has_function_privilege('anon', 'public._invoice_assign_no()', 'execute')
    and not has_function_privilege('authenticated', 'public._invoice_assign_no()', 'execute'));
  perform pg_temp.as_user(v_sales);
  select count(*) into v_n from invoices where org_id = v_org and invoice_no is not null;
  perform pg_temp.as_pg();
  perform pg_temp.chk('sales staff sees invoice_no through RLS', v_n >= 4, v_n::text);

  -- purging a test org removes its invoice counters
  perform public.purge_test_organisation(v_org2);
  perform pg_temp.chk('test-org purge removes its counters', not exists (select 1 from doc_counters where org_id = v_org2));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
