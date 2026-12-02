-- DB tests for 20270128100000_sale_cancellation (build-docs/features/sale-cancellation.md, acceptance criteria AC1-AC11).
-- Needs the shared helpers (res/chk/mkuser/as_user/as_pg). Ends in RAISE (rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_sales uuid; v_sales2 uuid; v_tech uuid;
  v_c1 uuid; v_c2 uuid; v_c3 uuid; v_c4 uuid; v_c5 uuid; v_c6 uuid; v_c7 uuid; v_c8 uuid;
  v_brand uuid; v_model uuid; v_ro uuid; v_spare uuid; v_gift uuid; v_plan uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_tomorrow date := (now() at time zone 'Asia/Kolkata')::date + 1;
  r jsonb; v_err text; v_n int; v_id uuid; v_id2 uuid; v_task uuid; v_ret uuid; v_tk uuid;
  v_a_prod uuid; v_a_spare uuid; v_b uuid; v_c uuid; v_d uuid; v_e uuid; v_e_amc uuid; v_f uuid; v_g uuid;
  sc sale_cancellations;
  v_ro_base jsonb;
begin
  -- ── setup ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  insert into organizations (name) values ('__TEST_sale_cancel') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set gst_rate = 18, discount_admin_max = 10, discount_tech_max = 5, referral_point_value = 50,
                      default_accounts_owner_id = null, prices_include_gst = false where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_sales2 := pg_temp.mkuser('sales_admin', v_org);
  v_tech := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id) values (v_org, v_tech);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ c1', '5552000001') returning id into v_c1;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ c2', '5552000002') returning id into v_c2;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ c4 referrer', '5552000004') returning id into v_c4;
  insert into customers (org_id, name, mobile, referred_by_customer_id) values (v_org, '__TEST_ c3', '5552000003', v_c4) returning id into v_c3;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ c5', '5552000005') returning id into v_c5;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ c6', '5552000006') returning id into v_c6;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ c7', '5552000007') returning id into v_c7;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ c8', '5552000008') returning id into v_c8;
  insert into addresses (org_id, customer_id, full_address, area, is_primary)
  select v_org, x, '__TEST_ 1 Main Road', 'Test area', true from unnest(array[v_c1, v_c2, v_c3, v_c5, v_c6, v_c7, v_c8]) x;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price, warranty_months)
    values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000, 12) returning id into v_ro;
  insert into spares (org_id, name, price) values (v_org, '__TEST_ filter', 500) returning id into v_spare;
  insert into gifts (org_id, name, threshold_amount, cost_price) values (v_org, '__TEST_ bottle', 5000, 150) returning id into v_gift;
  insert into amc_plans (org_id, name, years, price, visits_per_year) values (v_org, '__TEST_ AMC', 1, 3000, 4) returning id into v_plan;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values
    (v_org, 'product', v_ro, 10, 'warehouse'), (v_org, 'spare', v_spare, 20, 'warehouse'), (v_org, 'gift', v_gift, 10, 'warehouse')
  on conflict (org_id, item_type, item_id, location) do update set stock_qty = excluded.stock_qty;
  v_ro_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
                 'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1)), 'payment_followup_date', v_tomorrow);

  -- ── Sale A: RO (warranty + installation) + 2 spares + gift, fully paid cash ─────────────────────────────────────────
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c1, jsonb_build_object(
         'discount_percent', 0, 'payment_method', 'cash', 'gift_id', v_gift, 'amc', null,
         'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true, 'warranty_months', 12, 'installation', true)),
         'spare_items', jsonb_build_array(jsonb_build_object('item_id', v_spare, 'qty', 2))));
  perform pg_temp.as_pg();
  v_a_prod := (r ->> 'product_invoice_id')::uuid;
  v_a_spare := (r ->> 'spare_invoice_id')::uuid;
  perform pg_temp.chk('setup sale A: 2 bills, installation + warranty visits, gift given',
    v_a_prod is not null and v_a_spare is not null
    and exists (select 1 from service_tickets where invoice_id = v_a_prod and type = 'installation' and status in ('open', 'assigned'))
    and exists (select 1 from service_tickets t join warranties w on w.id = t.warranty_id where w.invoice_id = v_a_prod)
    and exists (select 1 from gift_logs where invoice_id = v_a_prod), r::text);

  -- AC1 who may ask, and what a request needs
  perform pg_temp.as_user(v_tech);
  begin perform public.request_sale_cancellation(v_a_prod, 'x'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC1 a technician cannot ask to cancel', v_err like '%only a master or sales admin%', v_err);
  perform pg_temp.as_user(v_sales);
  begin perform public.request_sale_cancellation(v_a_prod, '  '); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC1 reason required', v_err like '%give the reason%', v_err);
  begin perform public.request_sale_cancellation(v_a_prod, 'Not working', '[{"type":"usage","amount":100,"note":" "}]'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC1 every deduction needs a note', v_err like '%needs a note%', v_err);
  begin perform public.request_sale_cancellation(v_a_prod, 'Not working', '[{"type":"fun","amount":100,"note":"x"}]'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC1 unknown deduction type refused', v_err like '%deduction type%', v_err);
  begin perform public.request_sale_cancellation(v_a_prod, 'Not working', '[{"type":"usage","amount":0,"note":"x"}]'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC1 zero deduction refused', v_err like '%amount above 0%', v_err);
  begin perform public.request_sale_cancellation(v_a_prod, 'Not working', '[{"type":"usage","amount":20000,"note":"x"}]'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC1 deductions over the amount paid refused', v_err like '%cannot be more than the customer paid%', v_err);
  begin perform public.request_sale_cancellation(v_a_prod, 'Not working', '[]', true, v_tech, v_today - 1); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: pick-up in the past refused', v_err like '%today or later%', v_err);
  v_id := public.request_sale_cancellation(v_a_prod, ' Not working as expected ',
            '[{"type":"usage","amount":2000,"note":"Used 1 month"},{"type":"delivery_travel","amount":500,"note":"Two trips"}]');
  begin perform public.request_sale_cancellation(v_a_spare, 'again'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 request saved for both bills of the sale, reason trimmed, proposed deductions kept',
    (select status = 'requested' and reason = 'Not working as expected' and cardinality(invoice_ids) = 2
            and invoice_ids @> array[v_a_prod, v_a_spare] and jsonb_array_length(proposed_deductions) = 2 and requested_by = v_sales
       from sale_cancellations where id = v_id));
  perform pg_temp.chk('AC1 a second request on the same sale (other bill) refused', v_err like '%already waiting%', v_err);
  perform pg_temp.chk('AC1 the master is notified', exists (select 1 from notifications where org_id = v_org and role = 'master' and type = 'sale_cancel_requested' and ref_id = v_id));
  perform pg_temp.chk('AC1 nothing is cancelled yet', (select bool_and(cancelled_at is null) from invoices where id in (v_a_prod, v_a_spare)));

  -- AC2 only the master approves; checks at approval
  perform pg_temp.as_user(v_sales);
  begin perform public.approve_sale_cancellation(v_id); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 sales admin cannot approve', v_err like '%only the master%', v_err);
  perform pg_temp.as_pg();
  select id into v_tk from service_tickets where invoice_id = v_a_prod and type = 'installation' limit 1;
  update service_tickets set status = 'in_progress' where id = v_tk;
  perform pg_temp.as_user(v_master);
  begin perform public.approve_sale_cancellation(v_id, null, 'transfer', 'UTR1'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: technician on site -> approval refused', v_err like '%technician is working on this sale%', v_err);
  perform pg_temp.as_pg();
  update service_tickets set status = 'open' where id = v_tk;
  perform pg_temp.as_user(v_master);
  begin perform public.approve_sale_cancellation(v_id, null, 'transfer', ' '); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 non-cash refund needs a reference', v_err like '%needs its reference%', v_err);
  begin perform public.approve_sale_cancellation(v_id, null, null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 a refund needs a method', v_err like '%choose how%', v_err);
  r := public.approve_sale_cancellation(v_id, null, 'transfer', ' UTR123 ', true);
  begin perform public.approve_sale_cancellation(v_id, null, 'cash'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: approving twice refused', v_err like '%already approved%', v_err);
  perform pg_temp.as_user(v_sales);
  begin perform public.request_sale_cancellation(v_a_prod, 'again'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: asking again after approval refused', v_err like '%already cancelled%', v_err);
  perform pg_temp.as_pg();

  -- AC3 money
  select * into sc from sale_cancellations where id = v_id;
  perform pg_temp.chk('AC3 amounts: paid 12980, deductions 2500, refund 10480, written off 0, credit 10480',
    sc.bill_total = 12980 and sc.amount_paid = 12980 and sc.deduction_total = 2500 and sc.refund_amount = 10480
    and sc.written_off = 0 and sc.credit_total = 10480 and sc.credit_gst = round(1980 * 10480 / 12980.0, 2),
    format('total %s paid %s ded %s refund %s wo %s credit %s gst %s', sc.bill_total, sc.amount_paid, sc.deduction_total, sc.refund_amount, sc.written_off, sc.credit_total, sc.credit_gst));
  perform pg_temp.chk('AC3 credit note CN-0001, refund method/reference recorded, decided by master',
    public.credit_note_no(sc.credit_note_seq) = 'CN-0001' and r ->> 'credit_note_no' = 'CN-0001' and sc.refund_method = 'transfer'
    and sc.refund_reference = 'UTR123' and sc.refunded_at is not null and sc.decided_by = v_master and sc.gift_returned);
  perform pg_temp.chk('AC3 both bills cancelled and linked, payment status untouched',
    (select bool_and(cancelled_at is not null and cancellation_id = v_id and payment_status = 'paid') from invoices where id in (v_a_prod, v_a_spare)));

  -- AC4 visits, warranty
  perform pg_temp.chk('AC4 no open/assigned visit of the sale left; their appointments cancelled',
    not exists (select 1 from service_tickets t where t.status in ('open', 'assigned')
                 and (t.invoice_id = v_a_prod or t.warranty_id in (select id from warranties where invoice_id = v_a_prod)))
    and not exists (select 1 from appointments a join service_tickets t on t.id = a.ticket_id
                     where a.status = 'scheduled' and (t.invoice_id = v_a_prod or t.warranty_id in (select id from warranties where invoice_id = v_a_prod))));
  perform pg_temp.chk('AC4 cancelled visits carry the credit note in the reason',
    (select bool_and(cancellation_reason like 'Sale cancelled (credit note CN-0001)%') from service_tickets where id = v_tk));
  perform pg_temp.chk('AC4 warranty voided', (select bool_and(voided_at is not null and void_reason like '%CN-0001%' and next_service_date is null) from warranties where invoice_id = v_a_prod));

  -- AC11 returned items kept in returns
  perform pg_temp.chk('AC11 one returns row per line + the gift, in the shop (no pick-up)',
    (select count(*) = 3 and bool_and(status = 'approved' and collected_at is not null and cancellation_id = v_id)
            and count(*) filter (where item_type = 'product' and qty = 1) = 1 and count(*) filter (where item_type = 'spare' and qty = 2) = 1
            and count(*) filter (where item_type = 'gift' and qty = 1) = 1
       from returns where cancellation_id = v_id));

  -- guards (AC7 part)
  begin update invoices set amount_paid = 0 where id = v_a_prod; v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC7 a cancelled bill''s money can''t change', v_err like '%is cancelled%', v_err);
  perform pg_temp.as_user(v_master);
  begin update returns set qty = 5 where cancellation_id = v_id; v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: returns rows of a cancellation can''t be edited directly', v_err like '%only from the Cancellations screen%', v_err);

  -- AC5 stock decisions
  perform pg_temp.as_user(v_sales);
  select id into v_ret from returns where cancellation_id = v_id and item_type = 'product';
  begin perform public.decide_returned_stock(v_ret, 'restock'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 sales admin cannot decide stock', v_err like '%only the master or operations%', v_err);
  perform pg_temp.as_user(v_master);
  perform public.decide_returned_stock(v_ret, 'restock');
  begin perform public.decide_returned_stock(v_ret, 'restock'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 restock: RO back to 10, one sale_return movement, row completed',
    (select stock_qty = 10 from inventory where org_id = v_org and item_type = 'product' and item_id = v_ro and location = 'warehouse')
    and (select count(*) = 1 from inventory_movements where ref_id = v_ret and reason = 'sale_return' and change_qty = 1)
    and (select status = 'completed' and stock_action = 'restock' and restocked_at is not null and decided_by = v_master from returns where id = v_ret));
  perform pg_temp.chk('AC5 deciding twice refused', v_err like '%already decided%', v_err);

  -- spare: needs service -> task to the technician; complete -> waits for verify; verify -> stock; send back -> out; again -> in
  select id into v_ret from returns where cancellation_id = v_id and item_type = 'spare';
  perform pg_temp.as_user(v_master);
  begin perform public.decide_returned_stock(v_ret, 'service', v_tech, v_today - 1); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 service due date in the past refused', v_err like '%today or later%', v_err);
  begin perform public.decide_returned_stock(v_ret, 'service', null, v_tomorrow); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 service needs an assignee', v_err like '%who will service%', v_err);
  v_task := public.decide_returned_stock(v_ret, 'service', v_tech, v_tomorrow);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 service task: technician, due tomorrow, master is the assigner, row waits',
    (select assignee_id = v_tech and assigned_by = v_master and due_date = v_tomorrow and ref_type = 'sale_return_service' and ref_id = v_ret
            and title = 'Service returned __TEST_ filter x2 before it goes back to stock' from tasks where id = v_task)
    and (select stock_action = 'service' and service_task_id = v_task and restocked_at is null and status = 'approved' from returns where id = v_ret));
  perform pg_temp.as_user(v_tech);
  update tasks set started_at = now() where id = v_task;
  update tasks set status = 'done' where id = v_task;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 technician completes -> not in stock until the master verifies (18)',
    (select stock_qty = 18 from inventory where org_id = v_org and item_type = 'spare' and item_id = v_spare and location = 'warehouse'));
  perform pg_temp.as_user(v_master);
  update tasks set verified_at = now() where id = v_task;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 verified -> 2 spares back in stock (20), row completed',
    (select stock_qty = 20 from inventory where org_id = v_org and item_type = 'spare' and item_id = v_spare and location = 'warehouse')
    and (select status = 'completed' and restocked_at is not null from returns where id = v_ret));
  perform pg_temp.as_user(v_master);
  update tasks set status = 'open', status_reason = 'Still leaking' where id = v_task;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 sent back after restock -> units come out again (18), row waits',
    (select stock_qty = 18 from inventory where org_id = v_org and item_type = 'spare' and item_id = v_spare and location = 'warehouse')
    and (select status = 'approved' and restocked_at is null from returns where id = v_ret));
  perform pg_temp.as_user(v_tech);
  update tasks set status = 'done' where id = v_task;
  perform pg_temp.as_user(v_master);
  update tasks set verified_at = now() where id = v_task;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 completed + verified again -> back to 20, never counted twice',
    (select stock_qty = 20 from inventory where org_id = v_org and item_type = 'spare' and item_id = v_spare and location = 'warehouse')
    and (select sum(change_qty) = 2 and count(*) = 3 from inventory_movements where ref_id = v_ret));

  -- gift: service by the master himself, then cancelled (not repairable) -> never restocked
  select id into v_ret from returns where cancellation_id = v_id and item_type = 'gift';
  perform pg_temp.as_user(v_master);
  v_task := public.decide_returned_stock(v_ret, 'service', v_master, v_today);
  update tasks set status = 'cancelled', status_reason = 'Cracked, scrap it' where id = v_task;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 service cancelled -> no stock, row rejected (gift stays 9)',
    (select stock_qty = 9 from inventory where org_id = v_org and item_type = 'gift' and item_id = v_gift and location = 'warehouse')
    and (select status = 'rejected' and restocked_at is null from returns where id = v_ret)
    and not exists (select 1 from inventory_movements where ref_id = v_ret));

  -- ── Sale B: pending cheque blocks approval; cash refund needs no reference ──────────────────────────────────────────
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c2, v_ro_base);
  perform pg_temp.as_pg();
  v_b := (r ->> 'product_invoice_id')::uuid;
  perform public._open_cheque_clearance(v_org, v_b, null, 11800, '000777', 'SBI', v_sales);
  perform pg_temp.as_user(v_sales);
  v_id := public.request_sale_cancellation(v_b, 'Changed mind');
  perform pg_temp.as_user(v_master);
  begin perform public.approve_sale_cancellation(v_id, null, 'cash'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: uncleared cheque blocks the approval', v_err like '%cheque #000777 is not cleared yet%', v_err);
  perform public.mark_cheque_cleared((select id from cheque_clearances where invoice_id = v_b));
  r := public.approve_sale_cancellation(v_id, null, 'cash', null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 full refund in cash without reference; credit note CN-0002',
    (select refund_amount = 11800 and deduction_total = 0 and refund_method = 'cash' and refund_reference is null
            and public.credit_note_no(credit_note_seq) = 'CN-0002' from sale_cancellations where id = v_id), r::text);

  -- ── Sale C: points redeemed, referrer points, referral bonus, discount approval ─────────────────────────────────────
  insert into referral_points (org_id, customer_id, points, reason) values (v_org, v_c3, 10, '__TEST_ seed');
  insert into referral_points (org_id, customer_id, points, reason, ref_id, source) values (v_org, v_c4, 1, 'customer_referral', v_c3, 'customer_referral');
  perform pg_temp.as_user(v_master);
  r := public.create_sale(v_org, v_c3, v_ro_base || '{"discount_percent": 8}'::jsonb, null, 4);
  perform pg_temp.as_pg();
  v_c := (r ->> 'product_invoice_id')::uuid;
  insert into referral_bonus_events (org_id, customer_id, referred_by_user_id, source, qualifying_ref_id, qualified_at, rate_amount)
  values (v_org, v_c3, v_sales, 'sale', v_c, now(), 100);
  perform pg_temp.chk('setup sale C: 4 points used, discount approval pending',
    (select coalesce(sum(points), 0) = 6 from referral_points where customer_id = v_c3)
    and exists (select 1 from approvals where ref_id = v_c and type = 'discount' and status = 'pending'));
  perform pg_temp.as_user(v_master);
  v_id := public.request_sale_cancellation(v_c, 'Defective');
  r := public.approve_sale_cancellation(v_id, null, 'upi', 'UPI-9');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC6 used points given back (+4), balance 10',
    (select count(*) = 1 from referral_points where customer_id = v_c3 and reason = 'restored_on_sale_cancel' and points = 4 and ref_id = v_id)
    and (select sum(points) = 10 from referral_points where customer_id = v_c3) and (r ->> 'points_restored')::int = 4);
  perform pg_temp.chk('AC6 referrer''s points taken back (-1) when no other paid bill remains',
    (select count(*) = 1 from referral_points where customer_id = v_c4 and source = 'customer_referral_reversal' and points = -1 and ref_id = v_c3));
  perform pg_temp.chk('incentive: referral bonus of the sale voided',
    (select status = 'voided' and void_reason like 'Sale cancelled (credit note CN-0003)%' from referral_bonus_events where qualifying_ref_id = v_c));
  perform pg_temp.chk('AC7 pending discount approval closed', (select status = 'rejected' and approver_id = v_master from approvals where ref_id = v_c and type = 'discount'));
  perform pg_temp.chk('edge: no master notification for a request the master raised himself',
    not exists (select 1 from notifications where ref_id = v_id and type = 'sale_cancel_requested'));

  -- ── Sale D: part-paid; withdraw / reject; write-off; Outstanding ───────────────────────────────────────────────────
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c5, v_ro_base, null, 0, null, 3000);
  perform pg_temp.as_pg();
  v_d := (r ->> 'product_invoice_id')::uuid;
  perform pg_temp.chk('setup sale D: 3000 of 11800 paid, follow-up task open',
    exists (select 1 from tasks where ref_type = 'invoice_payment_followup' and ref_id = v_d and status = 'open'));
  perform pg_temp.as_user(v_sales);
  begin perform public.request_sale_cancellation(v_d, 'x', '[{"type":"usage","amount":3500,"note":"x"}]'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: deductions over a part payment refused (cap at paid)', v_err like '%cannot be more than the customer paid (3000.00)%', v_err);
  v_id := public.request_sale_cancellation(v_d, 'Wrong model');
  perform pg_temp.as_user(v_sales2);
  begin perform public.reject_sale_cancellation(v_id, 'no'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 another sales admin cannot close someone''s request', v_err like '%only the master (or the person who asked)%', v_err);
  perform pg_temp.as_user(v_sales);
  perform public.reject_sale_cancellation(v_id, 'Raised by mistake');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 the requester can withdraw (rejected with reason)', (select status = 'rejected' and reject_reason = 'Raised by mistake' from sale_cancellations where id = v_id));
  perform pg_temp.as_user(v_sales);
  v_id := public.request_sale_cancellation(v_d, 'Wrong model');
  perform pg_temp.as_user(v_master);
  begin perform public.reject_sale_cancellation(v_id, ''); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 rejecting needs a reason', v_err like '%give a reason%', v_err);
  begin perform public.approve_sale_cancellation(v_id, '[{"type":"usage","amount":3500,"note":"x"}]', 'cash'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC3 master''s deductions over the amount paid refused', v_err like '%cannot be more than the customer paid%', v_err);
  r := public.approve_sale_cancellation(v_id, '[{"type":"installation","amount":500,"note":"Installed"}]', 'cash');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 part-paid: refund 2500, written off 8800, credit 11300',
    (select refund_amount = 2500 and written_off = 8800 and credit_total = 11300 and jsonb_array_length(proposed_deductions) = 0
            and jsonb_array_length(deductions) = 1 from sale_cancellations where id = v_id));
  perform pg_temp.chk('AC7 payment follow-up tasks cancelled with the credit note',
    (select bool_and(status = 'cancelled' and status_reason like 'Sale cancelled (credit note CN-0004)%') from tasks where ref_type = 'invoice_payment_followup' and ref_id = v_d));
  perform pg_temp.as_user(v_master);
  begin perform public.record_additional_payment(v_org, v_d, 100, 'cash'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC7 no payment can be recorded on a cancelled bill (balance still on it)', v_err like '%is cancelled%', v_err);
  perform pg_temp.chk('AC7 Outstanding no longer lists the written-off bill',
    not exists (select 1 from public.report_customer_outstanding(null, 500) x where x.customer_id = v_c5)
    and (select x.outstanding_amount = 0 from public.report_customer_outstanding_detail(v_c5) x));
  perform pg_temp.as_pg();

  -- ── Sale E: RO + AMC -> contract cancelled ─────────────────────────────────────────────────────────────────────────
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c6, v_ro_base || jsonb_build_object('amc', jsonb_build_object('product_id', v_ro, 'plan_id', v_plan)));
  v_e := (r ->> 'product_invoice_id')::uuid;
  v_e_amc := (r ->> 'amc_invoice_id')::uuid;
  v_id := public.request_sale_cancellation(v_e_amc, 'Customer moving away');
  perform pg_temp.as_user(v_master);
  r := public.approve_sale_cancellation(v_id, null, 'cash');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 AMC sold with the sale: contract cancelled, its visits cancelled, both bills cancelled',
    (select cancelled_at is not null and cancel_reason like 'Sale cancelled (credit note CN-0005)%' from amc_contracts where invoice_id = v_e_amc)
    and not exists (select 1 from service_tickets t join amc_contracts ac on ac.id = t.contract_id where ac.invoice_id = v_e_amc and t.status in ('open', 'assigned'))
    and (select count(*) = 2 and bool_and(cancelled_at is not null) from invoices where id in (v_e, v_e_amc)), r::text);

  -- ── Sale F: pick-up by the technician ──────────────────────────────────────────────────────────────────────────────
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c7, v_ro_base);
  v_f := (r ->> 'product_invoice_id')::uuid;
  begin perform public.request_sale_cancellation(v_f, 'x', '[]', true, null, v_tomorrow); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC10 pick-up needs who collects', v_err like '%choose who will collect%', v_err);
  v_id := public.request_sale_cancellation(v_f, 'Noise', '[]', true, v_tech, v_tomorrow);
  perform pg_temp.as_user(v_master);
  r := public.approve_sale_cancellation(v_id, null, 'cash');
  perform pg_temp.as_pg();
  v_task := (r ->> 'pickup_task_id')::uuid;
  perform pg_temp.chk('AC10 pick-up task: technician, tomorrow, customer + items + primary address in it',
    (select assignee_id = v_tech and assigned_by = v_master and due_date = v_tomorrow and ref_type = 'sale_return_pickup' and ref_id = v_id
            and title like 'Collect returned items from __TEST_ c7 — CN-0006' and description like '%__TEST_ RO x1%' and description like '%__TEST_ 1 Main Road%'
            and description like '%5552000007%' from tasks where id = v_task), r::text);
  select id into v_ret from returns where cancellation_id = v_id;
  perform pg_temp.as_user(v_master);
  begin perform public.decide_returned_stock(v_ret, 'restock'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC10 can''t restock before the item reaches the shop', v_err like '%not reached the shop%', v_err);
  perform pg_temp.as_user(v_tech);
  update tasks set started_at = now() where id = v_task;
  update tasks set status = 'done' where id = v_task;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC10 pick-up completed -> items collected, master told to decide',
    (select collected_at is not null from returns where id = v_ret)
    and exists (select 1 from notifications where type = 'sale_return_collected' and ref_id = v_id));
  perform pg_temp.as_user(v_master);
  perform public.decide_returned_stock(v_ret, 'restock');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC10 then restocked', (select status = 'completed' from returns where id = v_ret));

  -- ── Sale G: customer brings it in -> master marks received, pick-up task closes ─────────────────────────────────────
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c8, v_ro_base);
  v_g := (r ->> 'product_invoice_id')::uuid;
  v_id := public.request_sale_cancellation(v_g, 'Leak', '[]', true, v_tech, v_tomorrow);
  perform pg_temp.as_user(v_master);
  r := public.approve_sale_cancellation(v_id, null, 'cash');
  v_n := public.mark_return_collected(v_id);
  perform pg_temp.as_pg();
  perform pg_temp.chk('edge: received at the shop -> rows collected, pick-up task cancelled with reason',
    v_n = 1 and (select status = 'cancelled' and status_reason = 'Items received at the shop' from tasks where id = (r ->> 'pickup_task_id')::uuid));

  -- ── bills that are not sales ───────────────────────────────────────────────────────────────────────────────────────
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ c9', '5552000009') returning id into v_c2;
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, payment_status, amount_paid)
  values (v_org, v_c1, 'rent', 100, 0, 0, 100, 'paid', 100) returning id into v_id2;
  begin update invoices set cancelled_at = now() where id = v_id2; v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: a bill can''t be marked cancelled outside an approval', v_err like '%only through an approved sale cancellation%', v_err);
  perform pg_temp.as_user(v_sales);
  begin perform public.request_sale_cancellation(v_id2, 'x'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: rent bill refused', v_err like '%only product, spare and AMC%', v_err);
  perform pg_temp.as_pg();
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, payment_status, amount_paid)
  values (v_org, v_c2, 'spare', 100, 0, 0, 100, 'paid', 100) returning id into v_id2;
  insert into service_tickets (org_id, customer_id, name_of_complaint, type, priority, status, channel, invoice_id)
  values (v_org, v_c2, '__TEST_ service', 'paid', 'normal', 'completed', 'walk_in', v_id2);
  perform pg_temp.as_user(v_sales);
  begin perform public.request_sale_cancellation(v_id2, 'x'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('edge: technician service bill refused', v_err like '%service bill%', v_err);
  perform pg_temp.as_pg();

  -- ── security + readers ─────────────────────────────────────────────────────────────────────────────────────────────
  perform pg_temp.chk('grants: the 6 RPCs for authenticated only, never anon',
    (select bool_and(has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
       ('request_sale_cancellation', 'approve_sale_cancellation', 'reject_sale_cancellation', 'mark_return_collected', 'decide_returned_stock'))
    and not has_function_privilege('anon', 'public.credit_note_no(integer)', 'execute'));
  perform pg_temp.chk('grants: internals not callable by clients',
    (select bool_and(not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
       ('_sale_cancel_bills', '_sale_cancel_deduction_total', '_sale_return_restock', '_sale_return_unstock', '_trg_sale_return_tasks',
        '_sale_cancel_check_pickup', '_sale_cancel_notify_master', '_sale_cancel_address_text', '_trg_invoice_cancel_guard',
        '_trg_payment_cancelled_bill', '_trg_returns_cancellation_guard')));
  perform pg_temp.chk('sale_cancellations: clients read only',
    has_table_privilege('authenticated', 'public.sale_cancellations', 'select')
    and not has_table_privilege('authenticated', 'public.sale_cancellations', 'insert')
    and not has_table_privilege('authenticated', 'public.sale_cancellations', 'update')
    and not has_table_privilege('anon', 'public.sale_cancellations', 'select'));
  perform pg_temp.as_user(v_tech);
  select count(*) into v_n from sale_cancellations;
  perform pg_temp.as_pg();
  perform pg_temp.chk('sale_cancellations: a technician sees none (staff only)', v_n = 0, v_n::text);
  perform pg_temp.chk('Outstanding readers skip cancelled bills (5 functions)',
    (select count(*) = 5 and bool_and(pg_get_functiondef(p.oid) like '%i.cancelled_at is null%') from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname in ('_sync_outstanding_tasks_for_org', 'report_customer_outstanding',
        'report_customer_outstanding_detail', 'close_outstanding_reminders_if_zero', 'close_outstanding_reminders_if_zero_bulk')));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
