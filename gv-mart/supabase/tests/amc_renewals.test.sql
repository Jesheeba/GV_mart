-- DB tests for 20270328100000_amc_renewals (build-docs/features/amc-renewal.md R1-R6, amc-call-outcomes.md C1-C5).
-- Needs the shared helpers (res/chk/mkuser/as_user/as_pg/sale) from the rehearsal prelude. Ends in RAISE (rolls back).
create function pg_temp.commit_now() returns void language plpgsql as $f$
begin set constraints all immediate; set constraints all deferred; end $f$;
-- runs one statement as a user, returns the error or 'no error'
create function pg_temp.try(p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare e text := 'no error';
begin
  perform pg_temp.as_user(p_uid);
  begin execute p_sql; exception when others then e := sqlerrm; end;
  perform pg_temp.as_pg(); return e;
end $f$;
-- a call result: pg_temp.call(user, contract, 'outcome', 'extra named args')
create function pg_temp.call(p_uid uuid, p_k uuid, p_o text, p_more text default '') returns text language sql as $f$
  select pg_temp.try(p_uid, format('select public.log_amc_renewal_followup(%L::uuid, %L%s)', p_k, p_o, case when p_more = '' then '' else ', ' || p_more end))
$f$;
-- an AMC ending on a date, put in directly
create function pg_temp.amc(p_org uuid, p_cust uuid, p_prod uuid, p_plan uuid, p_end date) returns uuid language plpgsql as $f$
declare v uuid;
begin
  insert into amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date, status) values (p_org, p_cust, p_prod, p_plan, p_end - 365, p_end, 'active') returning id into v;
  return v;
end $f$;

do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_ops uuid; v_sales uuid; v_sales2 uuid; v_other uuid; v_tp uuid; v_cu uuid; v_brand uuid; v_model uuid; v_ro uuid; v_ro2 uuid; v_plan uuid;
  c uuid[] := '{}'; k uuid; k2 uuid; n1 uuid; e text; n int; n2 int; t record; r record; j jsonb; i int; v_end date;
  v_today date := (now() at time zone 'Asia/Kolkata')::date; v_nwd date;
begin
  insert into organizations (name) values ('__TEST_renewal') returning id into v_org;
  insert into organizations (name) values ('__TEST_renewal other') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org); v_ops := pg_temp.mkuser('operation_admin', v_org); v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_sales2 := pg_temp.mkuser('sales_admin', v_org); v_other := pg_temp.mkuser('master', v_org2); v_tp := pg_temp.mkuser('technician', v_org); v_cu := pg_temp.mkuser('customer', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp, true);
  for i in 1..12 loop
    insert into customers (org_id, name, mobile, primary_profile_id) values (v_org, '__TEST_ r' || i, '55503000' || lpad(i::text, 2, '0'), case when i = 4 then v_cu end) returning id into k;
    c := c || k;
  end loop;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price, warranty_months) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000, 12) returning id into v_ro;
  insert into products (org_id, name, category, brand_id, model_id, price, warranty_months) values (v_org, '__TEST_ RO2', 'ro', v_brand, v_model, 10000, 12) returning id into v_ro2;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 100, 'warehouse');
  insert into amc_plans (org_id, name, years, price, price_per_year, visits_per_year) values (v_org, '__TEST_ Silver', 1, 1099, 1099, 4) returning id into v_plan;
  v_nwd := public.lead_next_working_day(v_org, v_today);

  -- ---------- C1 / C2: every call result ----------
  k := pg_temp.amc(v_org, c[1], v_ro, v_plan, v_today + 7);
  perform pg_temp.chk('C1 an unknown result is refused', pg_temp.call(v_ops, k, 'maybe') like '%Choose a call result%');
  perform pg_temp.chk('C1 call back needs a date', pg_temp.call(v_ops, k, 'call_back') like '%today or a later date%');
  perform pg_temp.chk('C1 call back refuses yesterday', pg_temp.call(v_ops, k, 'call_back', format('p_next_date => %L, p_next_time => ''11:00''', v_today - 1)) like '%today or a later date%');
  perform pg_temp.chk('C1 call back needs a time', pg_temp.call(v_ops, k, 'call_back', format('p_next_date => %L', v_today + 1)) like '%time to call back%');
  perform pg_temp.chk('C1 a date years away is refused', pg_temp.call(v_ops, k, 'move_day', format('''x'', %L', v_today + 400)) like '%within one year%');
  perform pg_temp.chk('C1 promised payment needs an amount', pg_temp.call(v_ops, k, 'promised_payment', format('p_next_date => %L', v_today + 1)) like '%amount%');
  perform pg_temp.chk('C1 another plan needs a note', pg_temp.call(v_ops, k, 'other_plan', format('p_next_date => %L', v_today + 1)) like '%Write a note%');
  perform pg_temp.chk('C1 move needs a reason', pg_temp.call(v_ops, k, 'move_day', format('p_next_date => %L', v_today + 1)) like '%Write a note%');
  perform pg_temp.chk('C1 wrong number needs a note', pg_temp.call(v_ops, k, 'wrong_number') like '%Write a note%');
  perform pg_temp.chk('C1 give to needs a person', pg_temp.call(v_ops, k, 'give_to', '''x''') like '%another person%');
  perform pg_temp.chk('C1 give to a technician is refused', pg_temp.call(v_ops, k, 'give_to', format('''x'', p_assignee_id => %L', v_tp)) like '%another person%');
  perform pg_temp.chk('C1 no needs a reason', pg_temp.call(v_ops, k, 'declined') like '%said no%');
  perform pg_temp.chk('C1 reason "other" needs a note', pg_temp.call(v_ops, k, 'declined', 'p_reason => ''other''') like '%Write a note%');
  perform pg_temp.chk('C1 refused results saved nothing', not exists (select 1 from amc_renewals where contract_id = k) and not exists (select 1 from tasks where ref_id = k));

  e := pg_temp.call(v_ops, k, 'call_back', format('p_next_date => %L, p_next_time => ''11:00''', v_today + 2));
  select * into t from tasks where ref_type = 'amc_renewal' and ref_id = k; select * into r from amc_renewals where contract_id = k;
  perform pg_temp.chk('C1 call back: one task on that day and time, with the person who saved it',
    e = 'no error' and t.due_date = v_today + 2 and (t.due_at at time zone 'Asia/Kolkata')::time = '11:00' and t.assignee_id = v_ops and t.status = 'open' and r.status = 'follow_up' and r.next_followup_date = v_today + 2, e);
  e := pg_temp.call(v_ops, k, 'give_to', format('''knows them'', p_assignee_id => %L', v_sales));
  select * into t from tasks where ref_id = k;
  perform pg_temp.chk('C1 give to: same task, new person, same date and time', e = 'no error' and t.assignee_id = v_sales and t.assigned_by = v_ops and t.due_date = v_today + 2 and t.due_at is not null
    and exists (select 1 from notifications where user_id = v_sales and type = 'task_assigned' and ref_id = t.id), e);
  e := pg_temp.call(v_sales, k, 'promised_payment', format('p_next_date => %L, p_amount => 1099', v_today + 3));
  select * into r from amc_renewals where contract_id = k; select * into t from tasks where ref_id = k;
  perform pg_temp.chk('C1 promised payment', e = 'no error' and r.promised_amount = 1099 and r.last_outcome = 'promised_payment' and t.due_date = v_today + 3 and t.due_at is null, e);
  e := pg_temp.call(v_sales, k, 'other_plan', format('''wants 2 years'', %L', v_today + 4)); select * into r from amc_renewals where contract_id = k;
  perform pg_temp.chk('C1 another plan keeps the note', e = 'no error' and r.remarks = 'wants 2 years' and r.promised_amount is null, e);
  e := pg_temp.call(v_sales, k, 'move_day', format('''festival'', %L', v_today + 5)); select * into t from tasks where ref_id = k;
  perform pg_temp.chk('C1 another day: task moves, first date kept', e = 'no error' and t.due_date = v_today + 5 and t.original_due_date = v_today + 2, e);
  perform pg_temp.chk('C1 every result is one line: who, result, new date',
    (select count(*) = 5 and bool_and(actor_name is not null and next_planned_date is not null) and array_agg(to_value order by id) @> '{call_back,give_to,promised_payment,other_plan,move_day}' from task_logs where task_id = t.id and kind = 'call'));

  -- ---------- C3 no answer ----------
  perform pg_temp.call(v_sales, k, 'no_answer'); perform pg_temp.call(v_sales, k, 'no_answer');
  select * into t from tasks where ref_id = k; select count(*) into n from notifications where type = 'amc_no_answer' and org_id = v_org;
  perform pg_temp.chk('C3 no answer moves to the next working day; no alert after two', t.due_date = v_nwd and n = 0, t.due_date || ' ' || n);
  perform pg_temp.call(v_sales, k, 'no_answer'); perform pg_temp.call(v_sales, k, 'no_answer');
  select count(*) into n from notifications where type = 'amc_no_answer' and org_id = v_org and role = 'operation_admin';
  perform pg_temp.chk('C3 the third alerts the operations manager, the fourth does not repeat it', n = 1, n::text);
  perform pg_temp.call(v_sales, k, 'other_plan', format('''spoke'', %L', v_today + 1)); select no_answer_count into n from amc_renewals where contract_id = k;
  perform pg_temp.chk('C3 a call that gets through resets the count', n = 0);

  -- ---------- C5 who may save ----------
  perform pg_temp.chk('C5 another sales person is refused', pg_temp.call(v_sales2, k, 'no_answer') like '%Only the person%');
  perform pg_temp.chk('C5 a technician is refused', pg_temp.call(v_tp, k, 'no_answer') like '%Only the person%');
  perform pg_temp.chk('C5 another shop is refused', pg_temp.call(v_other, k, 'no_answer') like '%not found%');
  select assignee_id into n1 from tasks where ref_id = k;
  perform pg_temp.chk('C5 the master can save without taking it over', pg_temp.call(v_master, k, 'other_plan', format('''m'', %L', v_today + 1)) = 'no error'
    and (select assignee_id from tasks where ref_id = k) = v_sales);
  e := pg_temp.call(v_sales, k, 'wrong_number', '''belongs to a shop''');
  perform pg_temp.chk('C1 wrong number goes to the operations manager today', e = 'no error' and (select assignee_id = v_ops and due_date = v_today from tasks where ref_id = k), e);
  perform pg_temp.chk('C2 after every result: a person and a date today or later', (select assignee_id is not null and due_date >= v_today from tasks where ref_id = k));

  -- ---------- the task itself is protected ----------
  select * into t from tasks where ref_id = k;
  perform pg_temp.try(v_ops, format('update tasks set started_at = now() where id = %L', t.id));
  e := pg_temp.try(v_ops, format('update tasks set status = ''done'' where id = %L', t.id));
  perform pg_temp.chk('G1 it cannot be finished by hand', e like '%call result%', e);
  perform pg_temp.chk('G1 or cancelled by hand', pg_temp.try(v_ops, format('update tasks set status = ''cancelled'', status_reason = ''x'' where id = %L', t.id)) like '%call result%');
  perform pg_temp.chk('G1 or moved by hand', pg_temp.try(v_ops, format('update tasks set due_date = due_date + 9 where id = %L', t.id)) like '%call result%');
  perform pg_temp.chk('G1 or made by hand', pg_temp.try(v_ops, format('insert into tasks (org_id, title, assignee_id, ref_type, ref_id) values (%L, ''x'', %L, ''amc_renewal'', %L)', v_org, v_ops, gen_random_uuid())) like '%created by the system%');
  perform pg_temp.chk('G1 reassigning by hand to a technician is refused', pg_temp.try(v_ops, format('update tasks set assignee_id = %L where id = %L', v_tp, t.id)) like '%renewal call goes to%');
  e := pg_temp.try(v_ops, format('update tasks set assignee_id = %L where id = %L', v_sales, t.id)) || ' / ' || pg_temp.try(v_sales, format('update tasks set started_at = now() where id = %L', t.id));
  perform pg_temp.chk('G1 reassigning by hand to a sales person and Start still work', e = 'no error / no error' and (select started_at is not null and assignee_id = v_sales from tasks where id = t.id), e);
  perform pg_temp.chk('G1 other tasks are not affected', pg_temp.try(v_ops, format('insert into tasks (org_id, title, assignee_id, due_date) values (%L, ''__TEST_ plain'', %L, %L)', v_org, v_tp, v_today)) = 'no error'
    and pg_temp.try(v_ops, 'update tasks set due_date = due_date + 1 where title = ''__TEST_ plain''') = 'no error');
  perform pg_temp.chk('G2 nobody can write renewals directly', pg_temp.try(v_master, format('update amc_renewals set status = ''renewed'' where contract_id = %L', k)) like '%permission denied%'
    and pg_temp.try(v_master, format('insert into amc_renewals (contract_id, org_id) values (%L, %L)', k, v_org)) like '%permission denied%');

  -- ---------- R3 / R4 / C4 customer said no, reopen ----------
  e := pg_temp.call(v_ops, k, 'declined', 'p_reason => ''price_high'''); select * into r from amc_renewals where contract_id = k; select * into t from tasks where ref_id = k;
  perform pg_temp.chk('R4 no: closed with the reason, task closed, nothing to verify', e = 'no error' and r.status = 'declined' and r.reason = 'price_high' and r.next_followup_date is null and t.status = 'done' and not t.verification_required, e);
  perform pg_temp.chk('C4 a closed one takes no more results until it is reopened', pg_temp.call(v_ops, k, 'no_answer') like '%Reopen it first%');
  perform pg_temp.chk('C4 reopen needs a date', pg_temp.call(v_ops, k, 'reopen') like '%today or a later date%');
  e := pg_temp.call(v_ops, k, 'reopen', format('p_next_date => %L', v_today + 1)); select * into r from amc_renewals where contract_id = k;
  perform pg_temp.chk('C4 reopen: same task, open again', e = 'no error' and r.status = 'follow_up' and r.reason is null and (select count(*) = 1 and bool_and(status = 'open' and due_date = v_today + 1) from tasks where ref_id = k), e);
  perform pg_temp.chk('C4 an open one cannot be reopened', pg_temp.call(v_ops, k, 'reopen', format('p_next_date => %L', v_today + 1)) like '%still open%');
  e := pg_temp.call(v_ops, k, 'do_not_contact');
  perform pg_temp.chk('C4 do not contact: closed, and STOP is recorded', e = 'no error' and (select status = 'declined' and reason = 'do_not_contact' from amc_renewals where contract_id = k)
    and exists (select 1 from customer_comm_prefs where org_id = v_org and mobile_key = '5550300001' and opt_out_non_job and not opt_out_all), e);

  -- ---------- R2 / R5: renewing on every sale path ----------
  k := pg_temp.amc(v_org, c[2], v_ro, v_plan, v_today + 7);
  perform pg_temp.call(v_ops, k, 'give_to', format('''x'', p_assignee_id => %L', v_sales));
  select count(*) into n from invoices where customer_id = c[2];
  e := pg_temp.try(v_sales, format('select public.renew_amc_contract(%L, %L, ''cash'')', k, v_plan)); perform pg_temp.commit_now();
  select * into r from amc_contracts where renewed_from_contract_id = k;
  perform pg_temp.chk('R2 Renew: starts when the old one ends, paid bill, task closed', e = 'no error' and r.start_date = v_today + 7 and (select status = 'renewed' and renewed_at is not null from amc_renewals where contract_id = k)
    and (select status = 'done' from tasks where ref_id = k) and (select payment_status = 'paid' and total > 0 from invoices where id = r.invoice_id), e);
  perform pg_temp.chk('R2 the new AMC has its 4 promised visits', (select count(*) = 4 from service_commitments where contract_id = r.id));
  e := pg_temp.try(v_sales, format('select public.renew_amc_contract(%L, %L, ''cash'')', k, v_plan)); select count(*) into n2 from invoices where customer_id = c[2];
  perform pg_temp.chk('R5 pressing Renew twice: refused, one AMC, one bill', e like '%already renewed%' and (select count(*) from amc_contracts where customer_id = c[2]) = 2 and n2 = n + 1, e);
  perform pg_temp.chk('R5 a call result on a renewed AMC is refused', pg_temp.call(v_ops, k, 'no_answer') like '%already renewed%');
  perform pg_temp.chk('R2 a technician and another shop cannot renew', pg_temp.try(v_tp, format('select public.renew_amc_contract(%L, %L)', k, v_plan)) like '%Only a sales person%'
    and pg_temp.try(v_other, format('select public.renew_amc_contract(%L, %L)', k, v_plan)) like '%not found%');
  k := pg_temp.amc(v_org, c[3], v_ro, v_plan, v_today - 200);
  e := pg_temp.try(v_sales, format('select public.renew_amc_contract(%L, %L)', k, v_plan)); select * into r from amc_contracts where renewed_from_contract_id = k;
  perform pg_temp.chk('R2 expired long ago: starts today; without payment the bill stays due', e = 'no error' and r.start_date = v_today and (select amount_paid = 0 and payment_status <> 'paid' from invoices where id = r.invoice_id), e);
  perform pg_temp.chk('R5 a failed sale leaves no AMC, bill or link', pg_temp.try(v_sales, format('select public.renew_amc_contract(%L, %L, ''transfer'')', r.id, v_plan)) like '%transaction ID%'
    and not exists (select 1 from amc_contracts where renewed_from_contract_id = r.id));

  k := pg_temp.amc(v_org, c[4], v_ro, v_plan, v_today + 5); perform pg_temp.call(v_ops, k, 'other_plan', format('''x'', %L', v_today + 1));
  e := pg_temp.try(v_cu, format('select public.renew_amc_plan(%L, %L, %L)', v_org, v_ro, v_plan));
  perform pg_temp.chk('R2 customer app renewal links and closes the task', e = 'no error' and (select count(*) = 1 from amc_contracts where renewed_from_contract_id = k) and (select status = 'done' from tasks where ref_id = k), e);
  k := pg_temp.amc(v_org, c[5], v_ro, v_plan, v_today + 5); perform pg_temp.call(v_ops, k, 'other_plan', format('''x'', %L', v_today + 1));
  e := pg_temp.try(v_tp, format('select public.sell_amc_plan_onsite(%L, %L, %L, %L, ''cash'')', v_org, c[5], v_ro, v_plan));
  perform pg_temp.chk('R2 on-site sale links and closes the task', e = 'no error' and (select count(*) = 1 from amc_contracts where renewed_from_contract_id = k) and (select status = 'done' from tasks where ref_id = k), e);
  k := pg_temp.amc(v_org, c[6], v_ro, v_plan, v_today + 5); perform pg_temp.call(v_ops, k, 'other_plan', format('''x'', %L', v_today + 1));
  j := pg_temp.sale(v_master, v_org, c[6], jsonb_build_object('spare_items', '[]'::jsonb, 'discount_percent', 0, 'payment_method', 'cash',
        'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true)), 'amc', jsonb_build_object('product_id', v_ro, 'plan_id', v_plan)));
  perform pg_temp.chk('R2 New Sale links and closes the task', j ->> 'error' is null and (select count(*) = 1 from amc_contracts where renewed_from_contract_id = k) and (select status = 'done' from tasks where ref_id = k), coalesce(j ->> 'error', ''));

  -- which AMC a sale renews
  k := pg_temp.amc(v_org, c[7], v_ro, v_plan, v_today + 61);
  k2 := pg_temp.amc(v_org, c[7], v_ro2, v_plan, v_today + 5);
  perform pg_temp.try(v_sales, format('select public.sell_amc_plan(%L, %L, %L, %L)', v_org, c[7], v_ro, v_plan));
  perform pg_temp.chk('R6 more than 60 days left, or another product: a separate AMC', not exists (select 1 from amc_contracts where renewed_from_contract_id in (k, k2)));
  k2 := pg_temp.amc(v_org, c[8], v_ro, v_plan, v_today + 3);
  k := pg_temp.amc(v_org, c[8], v_ro, v_plan, v_today - 20); perform pg_temp.call(v_ops, k, 'declined', 'p_reason => ''bought_new''');
  perform pg_temp.try(v_sales, format('select public.sell_amc_plan(%L, %L, %L, %L)', v_org, c[8], v_ro, v_plan));
  perform pg_temp.chk('R6 two units: the one still open is renewed, not the declined one', (select count(*) = 1 from amc_contracts where renewed_from_contract_id = k2) and not exists (select 1 from amc_contracts where renewed_from_contract_id = k and id <> k2));
  perform pg_temp.try(v_sales, format('update amc_contracts set renewed_from_contract_id = null where renewed_from_contract_id = %L', k2));
  perform pg_temp.chk('R6 the app cannot change the link', exists (select 1 from amc_contracts where renewed_from_contract_id = k2));

  -- ---------- cancelling ----------
  k := pg_temp.amc(v_org, c[9], v_ro, v_plan, v_today + 2); perform pg_temp.call(v_ops, k, 'give_to', format('''x'', p_assignee_id => %L', v_sales));
  perform pg_temp.try(v_sales, format('select public.renew_amc_contract(%L, %L, ''cash'')', k, v_plan)); select id into n1 from amc_contracts where renewed_from_contract_id = k;
  e := pg_temp.try(v_master, format('select public.cancel_amc_contract(%L, ''wrong plan'')', n1));
  perform pg_temp.chk('X1 the renewal is cancelled: the call comes back today to the same person', e = 'no error' and (select status = 'follow_up' and next_followup_date = v_today and renewed_at is null from amc_renewals where contract_id = k)
    and (select status = 'open' and assignee_id = v_sales and due_date = v_today from tasks where ref_id = k), e);
  e := pg_temp.try(v_sales, format('select public.renew_amc_contract(%L, %L, ''cash'')', k, v_plan));
  perform pg_temp.chk('X1 and it can be renewed again', e = 'no error' and (select count(*) = 1 from amc_contracts where renewed_from_contract_id = k and cancelled_at is null), e);
  k := pg_temp.amc(v_org, c[10], v_ro, v_plan, v_today - 40);
  perform pg_temp.try(v_sales, format('select public.renew_amc_contract(%L, %L, ''cash'')', k, v_plan)); select id into n1 from amc_contracts where renewed_from_contract_id = k;
  perform pg_temp.try(v_master, format('select public.cancel_amc_contract(%L, ''x'')', n1));
  perform pg_temp.chk('X1 more than 30 days after expiry no call comes back', (select status = 'declined' and reason = 'renewal_cancelled' from amc_renewals where contract_id = k) and not exists (select 1 from tasks where ref_id = k and status = 'open'));
  k := pg_temp.amc(v_org, c[11], v_ro, v_plan, v_today + 2); perform pg_temp.call(v_ops, k, 'no_answer');
  perform pg_temp.try(v_master, format('select public.cancel_amc_contract(%L, ''x'')', k));
  perform pg_temp.chk('X2 the AMC itself is cancelled: its call is cancelled', (select status = 'cancelled' from tasks where ref_id = k) and pg_temp.call(v_ops, k, 'no_answer') like '%is cancelled%');

  -- ---------- R1 views ----------
  v_end := date_trunc('week', v_today)::date + 6;
  delete from amc_contracts where customer_id = c[12];
  foreach n in array array[-1, 0, v_end - v_today, v_end - v_today + 1, (date_trunc('month', v_today) + interval '1 month')::date - 1 - v_today, (date_trunc('month', v_today) + interval '1 month')::date - v_today] loop
    perform pg_temp.amc(v_org, c[12], v_ro, v_plan, v_today + n);
  end loop;
  update amc_contracts set renewed_from_contract_id = null where customer_id = c[12]; delete from amc_renewals where org_id = v_org and contract_id in (select id from amc_contracts where customer_id = c[12]);
  perform pg_temp.as_user(v_ops);
  perform pg_temp.chk('R1 today', (select bool_and(expiry_date = v_today) and count(*) >= 1 from list_amc_renewals('expiring_today', p_search => '__TEST_ r12')));
  perform pg_temp.chk('R1 this week ends on Sunday', (select min(expiry_date) = v_today and max(expiry_date) <= v_end and count(*) filter (where expiry_date = v_end) >= 1 from list_amc_renewals('expiring_week', p_search => '__test_ R12')));
  perform pg_temp.chk('R1 this month ends on its last day', (select max(expiry_date) = (date_trunc('month', v_today) + interval '1 month')::date - 1 from list_amc_renewals('expiring_month', p_search => '__TEST_ r12')));
  perform pg_temp.chk('R1 expired, not renewed: only past dates', (select count(*) = 1 and max(expiry_date) = v_today - 1 from list_amc_renewals('expired_not_renewed', p_search => '__TEST_ r12')));
  perform pg_temp.chk('R1 a declined one stays under expired, a renewed one does not', exists (select 1 from list_amc_renewals('expired_not_renewed', p_search => '__TEST_ r8') where renewal_status = 'declined')
    and not exists (select 1 from list_amc_renewals('expired_not_renewed', p_search => '__TEST_ r3')));
  perform pg_temp.chk('R1 renewed this month; not in other dates', exists (select 1 from list_amc_renewals('renewed', p_search => '__TEST_ r3')) and not exists (select 1 from list_amc_renewals('renewed', v_today + 40, v_today + 50)));
  perform pg_temp.chk('R1 cancelled ones are never listed', not exists (select 1 from list_amc_renewals('all', p_search => '__TEST_ r11')));
  perform pg_temp.chk('R1 all ten fields, found by mobile', (select customer_name = '__TEST_ r1' and product_name = '__TEST_ RO' and plan_name = '__TEST_ Silver' and renewal_amount = 1099 and last_followup_at is not null
    and task_id is not null and renewal_status = 'declined' and expiry_date is not null and remarks is not null and assignee_name is not null from list_amc_renewals(p_search => '5550300001')));
  perform pg_temp.as_pg();
  perform pg_temp.chk('R1 no list for technicians and customers; another shop sees nothing', pg_temp.try(v_tp, 'select * from list_amc_renewals()') like '%Only office staff%' and pg_temp.try(v_cu, 'select * from list_amc_renewals()') like '%Only office staff%'
    and pg_temp.try(v_other, 'do $x$ begin if exists (select 1 from public.list_amc_renewals()) then raise exception ''leak''; end if; end $x$') = 'no error');
  perform pg_temp.chk('G3 server-only functions are closed, nothing is open to visitors', not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
     and p.proname ~ 'amc_renewal|renew_amc_contract|list_renewal_people|_amc_office' and (has_function_privilege('anon', p.oid, 'execute') or (p.proname like '\_%' and has_function_privilege('authenticated', p.oid, 'execute')))));
  perform pg_temp.commit_now();
  perform pg_temp.chk('no link or ledger errors were reported', not exists (select 1 from notifications where org_id = v_org and type = 'service_ledger_error'),
    coalesce((select string_agg(body, ' / ') from notifications where org_id = v_org and type = 'service_ledger_error'), ''));
  raise exception 'RESULTS%', E'\n' || (select string_agg(x.line, E'\n' order by x.n) from pg_temp.res x);
end $t$;
