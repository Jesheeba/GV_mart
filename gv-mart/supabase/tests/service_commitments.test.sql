-- DB tests for 20270326100000_service_commitments (build-docs/features/amc-service-ledger.md AC1-AC8).
-- Needs the shared helpers (res/chk/mkuser/as_user/as_pg/sale) from the rehearsal prelude. Ends in RAISE (rolls back).
-- "commit" below = the deferred triggers run now, as they do at the end of a real sale.
create function pg_temp.commit_now() returns void language plpgsql as $f$
begin set constraints all immediate; set constraints all deferred; perform set_config('app.visit_move_reason', '', true); end $f$;
create function pg_temp.err(p_sql text) returns text language plpgsql as $f$
begin execute p_sql; return 'no error'; exception when others then return sqlerrm; end $f$;

do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_ops uuid; v_sales uuid; v_other uuid; v_tp uuid; v_tp2 uuid; v_tech uuid; v_cu uuid; v_cu2 uuid;
  v_c uuid; v_c2 uuid; v_c3 uuid; v_c4 uuid; v_c5 uuid; v_brand uuid; v_model uuid; v_ro uuid; v_plan uuid;
  r jsonb; v_k uuid; v_w uuid; v_w2 uuid; v_id uuid; v_id2 uuid; v_t uuid; v_t2 uuid; v_ap uuid; e text; n int; n2 int; v_d date; v_ts timestamptz;
  v_today date := (now() at time zone 'Asia/Kolkata')::date; v_wd date; v_wd2 date; x record;
begin
  insert into organizations (name) values ('__TEST_ledger') returning id into v_org;
  insert into organizations (name) values ('__TEST_ledger other') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org); v_ops := pg_temp.mkuser('operation_admin', v_org); v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_other := pg_temp.mkuser('master', v_org2); v_tp := pg_temp.mkuser('technician', v_org); v_tp2 := pg_temp.mkuser('technician', v_org);
  v_cu := pg_temp.mkuser('customer', v_org); v_cu2 := pg_temp.mkuser('customer', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp, true) returning id into v_tech;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp2, true);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ l1', '5550200001') returning id into v_c;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ l2', '5550200002') returning id into v_c2;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ l3', '5550200003') returning id into v_c3;
  insert into customers (org_id, name, mobile, primary_profile_id) values (v_org, '__TEST_ l4', '5550200004', v_cu) returning id into v_c4;
  insert into customers (org_id, name, mobile, primary_profile_id) values (v_org, '__TEST_ l5', '5550200005', v_cu2) returning id into v_c5;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price, warranty_months) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000, 12) returning id into v_ro;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 100, 'warehouse');
  insert into amc_plans (org_id, name, years, price, price_per_year, visits_per_year) values (v_org, '__TEST_ Silver', 1, 1099, 1099, 4) returning id into v_plan;
  v_wd := public._visit_working_day(v_org, v_today + 20); v_wd2 := public._visit_working_day(v_org, v_wd + 1);

  -- ---------- AC1 / AC8: every sale path ----------
  perform pg_temp.as_user(v_master);
  r := public.sell_amc_plan(v_org, v_c, v_ro, v_plan, v_today + 30, null, null);
  perform pg_temp.as_pg(); perform pg_temp.commit_now();
  v_k := (r ->> 'contract_id')::uuid;
  perform pg_temp.chk('AC1 Sell AMC: 4 promises, numbered 1-4, original date = job date, linked, pending',
    (select count(*) = 4 and array_agg(s.visit_no order by s.visit_no) = '{1,2,3,4}' and bool_and(s.status = 'pending' and s.original_due_date = s.current_due_date
       and s.original_due_date = (a.scheduled_at at time zone 'Asia/Kolkata')::date and t.visit_no = s.visit_no)
       from service_commitments s join service_tickets t on t.id = s.ticket_id join appointments a on a.ticket_id = t.id where s.contract_id = v_k));

  r := pg_temp.sale(v_master, v_org, v_c2, jsonb_build_object('spare_items', '[]'::jsonb, 'discount_percent', 0, 'payment_method', 'cash',
        'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 2, 'warranty', true)),
        'amc', jsonb_build_object('product_id', v_ro, 'plan_id', v_plan)));
  perform pg_temp.commit_now();
  select id into v_k from amc_contracts where customer_id = v_c2;
  perform pg_temp.chk('AC1 New Sale: 4 AMC promises and 4 per warranty (2 units)',
    (select count(*) from service_commitments where contract_id = v_k) = 4
    and (select array_agg(c order by c) from (select count(*) c from service_commitments s join warranties w on w.id = s.warranty_id where w.customer_id = v_c2 group by w.id) z) = '{4,4}', coalesce(r ->> 'error', ''));
  select s.warranty_id, count(*) into v_w, n from service_commitments s join warranties w on w.id = s.warranty_id
    where w.customer_id = v_c2 and s.covered_by_commitment_id is not null group by 1;
  select id into v_w2 from warranties where customer_id = v_c2 and id <> v_w;
  perform pg_temp.chk('D7 only one of the two units pairs with the AMC, on 3 visits', n = 3 and v_w2 is not null, n::text);
  perform pg_temp.chk('D7 a paired visit shares the AMC job and date; its own promise date is kept',
    (select bool_and(s.ticket_id = a.ticket_id and s.current_due_date = a.current_due_date and abs(s.original_due_date - a.original_due_date) <= 15)
       from service_commitments s join service_commitments a on a.id = s.covered_by_commitment_id where s.warranty_id = v_w));
  perform pg_temp.chk('D7 the second job card of the same trip is cancelled with the reason, the other unit keeps its 4 jobs',
    (select count(*) from service_tickets where warranty_id = v_w and status = 'cancelled' and cancellation_reason = 'Done together with the AMC service') = 3
    and (select count(*) from service_tickets where warranty_id = v_w and status <> 'cancelled') = 1
    and (select count(*) from service_tickets where warranty_id = v_w2 and status <> 'cancelled') = 4
    and not exists (select 1 from service_commitments where warranty_id = v_w and status = 'cancelled'));

  perform pg_temp.as_user(v_tp);
  begin r := public.sell_amc_plan_onsite(v_org, v_c3, v_ro, v_plan, 'cash'); exception when others then r := jsonb_build_object('error', sqlerrm); end;
  perform pg_temp.as_pg(); perform pg_temp.commit_now();
  perform pg_temp.chk('AC1 on-site sale: 4 promises', (select count(*) from service_commitments s join amc_contracts c on c.id = s.contract_id where c.customer_id = v_c3) = 4, coalesce(r ->> 'error', ''));

  perform pg_temp.as_user(v_cu);
  begin r := public.renew_amc_plan(p_org_id => v_org, p_product_id => v_ro, p_plan_id => v_plan); exception when others then r := jsonb_build_object('error', sqlerrm); end;
  perform pg_temp.as_pg(); perform pg_temp.commit_now();
  perform pg_temp.chk('AC1 customer app: 4 promises, numbered 1-4, all with a job',
    (select count(*) = 4 and array_agg(visit_no order by visit_no) = '{1,2,3,4}' and bool_and(ticket_id is not null)
       from service_commitments s join amc_contracts c on c.id = s.contract_id where c.customer_id = v_c4), coalesce(r ->> 'error', ''));
  perform pg_temp.as_user(v_cu2);
  begin perform public.register_product_via_qr(v_org, v_ro, 'LEDGER-1', v_today); e := ''; exception when others then e := sqlerrm; end;
  perform pg_temp.as_pg(); perform pg_temp.commit_now();
  perform pg_temp.chk('AC8 QR registration: 4 warranty promises', (select count(*) from service_commitments s join warranties w on w.id = s.warranty_id where w.customer_id = v_c5) = 4, e);

  -- back-dated: past visits stay on record as not scheduled
  perform pg_temp.as_pg();
  insert into warranties (org_id, customer_id, product_id, start_date, expiry_date) values (v_org, v_c3, v_ro, v_today - 200, (v_today - 200 + interval '12 months')::date) returning id into v_w2;
  perform pg_temp.commit_now();
  perform pg_temp.chk('back-dated warranty with no jobs: 2 not scheduled, 2 pending without a job',
    (select count(*) filter (where status = 'not_scheduled') = 2 and count(*) filter (where status = 'pending' and ticket_id is null) = 2 from service_commitments where warranty_id = v_w2));

  -- ---------- AC2 / AC6 ----------
  select id into v_k from amc_contracts where customer_id = v_c;
  select id, ticket_id, original_due_date into v_id, v_t, v_d from service_commitments where contract_id = v_k and visit_no = 2;
  perform pg_temp.chk('AC2 the original date cannot be changed, even by the database owner',
    pg_temp.err(format('update service_commitments set original_due_date = original_due_date + 1 where id = %L', v_id)) like '%can never be changed%');
  for x in select * from (values ('master', v_master, true), ('operation_admin', v_ops, true), ('sales_admin', v_sales, true),
                                 ('technician', v_tp, false), ('customer', v_cu, false), ('other org master', v_other, false)) q(who, uid, sees) loop
    perform pg_temp.as_user(x.uid);
    select count(*) into n from public.service_commitments where org_id = v_org;
    e := pg_temp.err(format('update public.service_commitments set status = %L where id = %L', 'cancelled', v_id));
    perform pg_temp.as_pg();
    perform pg_temp.chk(format('AC6 %s: read %s, direct write refused', x.who, x.sees), (n > 0) = x.sees and e like 'permission denied%', n || ' ' || e);
  end loop;
  perform pg_temp.chk('AC6 anon has no access to the tables or actions; helpers are closed to signed-in users',
    not has_table_privilege('anon', 'public.service_commitments', 'select') and not has_table_privilege('anon', 'public.service_commitment_delays', 'select')
    and not has_function_privilege('anon', 'public.reschedule_service_visit(uuid,date,text)', 'execute')
    and not has_function_privilege('anon', 'public.create_service_visit_job(uuid)', 'execute')
    and not exists (select 1 from pg_proc p where pronamespace = 'public'::regnamespace and (proname like '\_service\_commitment%' or proname = '_service_ledger_error')
                     and has_function_privilege('authenticated', p.oid, 'execute')));

  -- ---------- AC3: reschedule ----------
  perform pg_temp.as_user(v_other); e := pg_temp.err(format('select public.reschedule_service_visit(%L, %L, %L)', v_id, v_wd, 'x')); perform pg_temp.as_pg();
  perform pg_temp.chk('AC6 another organisation cannot move it', e like '%not found%', e);
  perform pg_temp.as_user(v_sales); e := pg_temp.err(format('select public.reschedule_service_visit(%L, %L, %L)', v_id, v_wd, 'x')); perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 sales cannot move it (office only)', e like '%Only the office%', e);
  perform pg_temp.as_user(v_tp); e := pg_temp.err(format('select public.reschedule_service_visit(%L, %L, %L)', v_id, v_wd, 'x')); perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 a technician who does not have the job cannot move it', e like '%Only the office%', e);
  perform pg_temp.as_user(v_master);
  e := concat_ws(' | ', pg_temp.err(format('select public.reschedule_service_visit(%L, %L, %L)', v_id, v_wd, '  ')),
                 pg_temp.err(format('select public.reschedule_service_visit(%L, %L, %L)', v_id, v_today - 1, 'x')),
                 pg_temp.err(format('select public.reschedule_service_visit(%L, null, %L)', v_id, 'x')),
                 pg_temp.err(format('select public.reschedule_service_visit(%L, %L, %L)', v_id, v_today + 7 + (7 - extract(isodow from v_today)::int), 'x')));
  perform pg_temp.chk('AC3 no reason, past date, no date, Sunday: each refused',
    e like '%Give a reason%|%today or a later%|%today or a later%|%not a working day%', e);
  perform public.reschedule_service_visit(v_id, v_wd, 'Customer travelling');
  perform pg_temp.commit_now(); perform pg_temp.as_pg();
  perform pg_temp.as_user(v_ops); perform public.reschedule_service_visit(v_id, v_wd2, 'Second reason'); perform pg_temp.commit_now(); perform pg_temp.as_pg();
  perform pg_temp.as_user(v_ops); perform public.reschedule_service_visit(v_id, v_wd2, 'Same day again'); perform pg_temp.commit_now(); perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 two moves logged in order with from, to, reason and who; the same date adds none',
    (select array_agg(from_date || '>' || to_date || ' ' || reason || ' ' || source || ' ' || (actor_id = v_master) order by created_at) from service_commitment_delays where commitment_id = v_id)
     = array[v_d || '>' || v_wd || ' Customer travelling staff true', v_wd || '>' || v_wd2 || ' Second reason staff false'],
    (select string_agg(from_date || '>' || to_date || ' ' || reason || ' ' || source || ' ' || coalesce((actor_id = v_master)::text, 'null'), ' ; ' order by created_at) from service_commitment_delays where commitment_id = v_id));
  perform pg_temp.chk('AC3 the job moved with it, original date kept',
    (select s.original_due_date = v_d and s.current_due_date = v_wd2 and (a.scheduled_at at time zone 'Asia/Kolkata')::date = v_wd2
       from service_commitments s join appointments a on a.ticket_id = s.ticket_id where s.id = v_id));
  perform pg_temp.chk('AC3 the move log cannot be edited or deleted',
    pg_temp.err('update service_commitment_delays set reason = ''x''') like '%append-only%' and pg_temp.err('delete from service_commitment_delays') like '%append-only%');
  perform pg_temp.as_user(v_ops);
  e := pg_temp.err(format('update public.appointments set scheduled_at = scheduled_at + interval ''1 day'' where ticket_id = %L', v_t)); perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 a direct date change by a signed-in user is refused', e like '%with a reason%', e);

  -- existing staff flow (availability call) and technician pass keep working, with their reason
  select id into v_ap from appointments where ticket_id = v_t;
  perform pg_temp.as_user(v_ops);
  e := pg_temp.err(format('select public.log_confirmed_availability(%L, %L, %L, %L, %L, %L)', v_ap, 'customer_followup', v_wd, '10:00', '12:00', 'after lunch'));
  perform pg_temp.as_pg(); perform pg_temp.commit_now();
  perform pg_temp.chk('AC4 availability call: moved and logged as the customer''s reason',
    (select reason || '/' || source from service_commitment_delays where commitment_id = v_id order by created_at desc limit 1) = 'customer followup: after lunch/customer', e);
  select id, ticket_id into v_id2, v_t2 from service_commitments where contract_id = v_k and visit_no = 3;
  update appointments set scheduled_at = public._visit_start_ts(v_org, v_wd), technician_id = v_tech where ticket_id = v_t2 returning id into v_ap;
  update service_tickets set status = 'assigned' where id = v_t2;
  perform pg_temp.commit_now();
  perform pg_temp.chk('AC4 a server-side move without a reason is logged as system',
    (select reason || '/' || source from service_commitment_delays where commitment_id = v_id2) = 'No reason recorded/system');
  perform pg_temp.as_user(v_tp);
  e := pg_temp.err(format('select public.technician_pass_job(gen_random_uuid(), %L, %L, %L)', v_ap, 'more_work', 'pump'));
  perform pg_temp.as_pg(); perform pg_temp.commit_now();
  perform pg_temp.chk('AC4 passed job: moved and logged with the technician''s reason',
    (select reason || '/' || source from service_commitment_delays where commitment_id = v_id2 order by created_at desc limit 1) = 'more work: pump/technician'
    and (select s.current_due_date = (a.scheduled_at at time zone 'Asia/Kolkata')::date and s.current_due_date > v_wd from service_commitments s join appointments a on a.ticket_id = s.ticket_id where s.id = v_id2), e);

  -- ---------- AC4: completion, first date wins, reopen ----------
  v_ts := ((v_today - 2) + time '15:00') at time zone 'Asia/Kolkata';
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, v_t2, v_tech, v_ts - interval '1 hour', v_ts);
  update service_tickets set status = 'completed' where id = v_t2;
  perform pg_temp.chk('AC4 done: actual date = the day the work ended, original kept',
    (select status = 'completed' and actual_service_date = v_today - 2 and original_due_date > actual_service_date from service_commitments where id = v_id2));
  update service_visits set timer_end = now() where ticket_id = v_t2; update service_tickets set status = 'completed' where id = v_t2;
  perform pg_temp.chk('AC4 completed twice: the first actual date stays', (select actual_service_date = v_today - 2 from service_commitments where id = v_id2));
  perform pg_temp.as_user(v_ops); e := pg_temp.err(format('select public.reschedule_service_visit(%L, %L, %L)', v_id2, v_wd, 'x')); perform pg_temp.as_pg();
  perform pg_temp.chk('a finished visit cannot be moved', e like '%already done%', e);
  select count(*) into n from service_commitment_delays where commitment_id = v_id2;
  update service_tickets set status = 'open' where id = v_t2;
  perform pg_temp.chk('reopened: owed again, actual date cleared, move log kept',
    (select status = 'pending' and actual_service_date is null and completed_at is null from service_commitments where id = v_id2)
    and (select count(*) from service_commitment_delays where commitment_id = v_id2) = n);
  -- one job, two promises
  select s.id, s.ticket_id, s.covered_by_commitment_id into v_id, v_t, v_id2 from service_commitments s where s.warranty_id = v_w and covered_by_commitment_id is not null order by visit_no limit 1;
  perform pg_temp.as_user(v_ops); perform public.reschedule_service_visit(v_id, v_wd, 'Paired move'); perform pg_temp.as_pg(); perform pg_temp.commit_now();
  perform pg_temp.chk('D7 moving a paired visit moves and logs both promises',
    (select count(*) from service_commitment_delays where commitment_id in (v_id, v_id2) and reason = 'Paired move') = 2
    and (select count(*) from service_commitments where id in (v_id, v_id2) and current_due_date = v_wd) = 2);
  update service_tickets set status = 'completed' where id = v_t;
  perform pg_temp.chk('D7 one completed job completes both promises', (select count(*) from service_commitments where id in (v_id, v_id2) and status = 'completed' and actual_service_date = v_today) = 2);

  -- ---------- AC5: deleted job, new job, cancelled visit ----------
  select id, ticket_id into v_id, v_t from service_commitments where contract_id = v_k and visit_no = 4;
  perform pg_temp.as_user(v_ops); e := pg_temp.err(format('select public.delete_service_ticket(%L)', v_t)); perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 staff cannot delete the job of a promised visit', e like '%cancel it with a reason%', e);
  delete from service_tickets where id = v_t;
  perform pg_temp.chk('AC5 a direct database delete keeps the promise, without a job', (select status = 'pending' and ticket_id is null from service_commitments where id = v_id));
  select count(*) into n from service_commitments where contract_id = v_k;
  perform pg_temp.as_user(v_sales); e := pg_temp.err(format('select public.create_service_visit_job(%L)', v_id)); perform pg_temp.as_pg();
  perform pg_temp.chk('sales cannot create the job', e like '%Only the master%', e);
  perform pg_temp.as_user(v_ops); v_t := public.create_service_visit_job(v_id); e := pg_temp.err(format('select public.create_service_visit_job(%L)', v_id)); perform pg_temp.as_pg(); perform pg_temp.commit_now();
  perform pg_temp.chk('AC5 a new job is linked to the same promise, on its date, no extra promise and no move logged',
    (select s.ticket_id = v_t and t.contract_id = v_k and t.visit_no = 4 and t.name_of_complaint = 'AMC scheduled service 4 of 4' and (a.scheduled_at at time zone 'Asia/Kolkata')::date = s.original_due_date
       from service_commitments s join service_tickets t on t.id = s.ticket_id join appointments a on a.ticket_id = t.id where s.id = v_id)
    and (select count(*) from service_commitments where contract_id = v_k) = n and not exists (select 1 from service_commitment_delays where commitment_id = v_id));
  perform pg_temp.chk('a second job for the same visit is refused', e like '%already has a job%', e);
  perform pg_temp.as_user(v_ops); perform public.cancel_service_ticket(v_t, 'Customer said no'); e := pg_temp.err(format('select public.create_service_visit_job(%L)', v_id)); perform pg_temp.as_pg();
  perform pg_temp.chk('cancelled job: the visit is cancelled with the reason and needs a date first',
    (select status = 'cancelled' and cancel_reason = 'Customer said no' from service_commitments where id = v_id) and e like '%date first%', e);
  perform pg_temp.as_user(v_ops); perform public.reschedule_service_visit(v_id, v_wd, 'Changed mind'); v_t2 := public.create_service_visit_job(v_id); perform pg_temp.as_pg(); perform pg_temp.commit_now();
  perform pg_temp.chk('a cancelled visit comes back with a date, a reason and a new job',
    (select status = 'pending' and ticket_id = v_t2 and v_t2 <> v_t and current_due_date = v_wd from service_commitments where id = v_id)
    and exists (select 1 from service_commitment_delays where commitment_id = v_id and reason = 'Changed mind'));
  update service_tickets set status = 'converted' where id = v_t2;
  perform pg_temp.chk('a job turned into a sale leaves the visit owed', (select status = 'pending' from service_commitments where id = v_id));
  -- expiry / renewal
  update amc_contracts set status = 'expired' where id = v_k;
  perform pg_temp.chk('AC5 expiry changes nothing', (select count(*) from service_commitments where contract_id = v_k and status = 'pending') = 4);
  -- warranty job
  select id into v_id from service_commitments where warranty_id = v_w2 and status = 'not_scheduled' order by visit_no limit 1;
  perform pg_temp.as_user(v_ops); perform public.reschedule_service_visit(v_id, v_wd, 'Missed before'); v_t := public.create_service_visit_job(v_id); perform pg_temp.as_pg(); perform pg_temp.commit_now();
  perform pg_temp.chk('AC8 a never-scheduled warranty visit can be given a date and a job',
    (select s.status = 'pending' and s.ticket_id = v_t and t.warranty_id = v_w2 and t.type::text = 'warranty' from service_commitments s join service_tickets t on t.id = s.ticket_id where s.id = v_id));

  -- ---------- cancelling an AMC / a warranty ----------
  select id into v_k from amc_contracts where customer_id = v_c2;
  delete from service_tickets where id = (select ticket_id from service_commitments where contract_id = v_k and visit_no = 4); -- a visit with no job is cancelled too
  perform pg_temp.as_user(v_master); perform public.cancel_amc_contract(v_k, 'Refund'); perform pg_temp.as_pg(); perform pg_temp.commit_now();
  perform pg_temp.chk('AMC cancelled: open AMC visits cancelled, the done one kept',
    (select count(*) filter (where status = 'cancelled') = 3 and count(*) filter (where status = 'completed') = 1 from service_commitments where contract_id = v_k));
  perform pg_temp.chk('AMC cancelled: the warranty visits riding on it are owed again without a job, and the office is told',
    (select count(*) from service_commitments where warranty_id = v_w and status = 'pending' and ticket_id is null and covered_by_commitment_id is null) = 2
    and exists (select 1 from notifications where org_id = v_org and type = 'service_visit_no_job'));
  update warranties set voided_at = now(), void_reason = 'returned' where id = v_w;
  perform pg_temp.chk('warranty cancelled: its open visits are cancelled, the done one kept',
    (select count(*) filter (where status = 'cancelled') = 3 and count(*) filter (where status = 'completed') = 1 from service_commitments where warranty_id = v_w));
  select id into v_id from service_commitments where warranty_id = v_w and status = 'cancelled' limit 1;
  perform pg_temp.as_user(v_ops); e := pg_temp.err(format('select public.reschedule_service_visit(%L, %L, %L)', v_id, v_wd, 'x')); perform pg_temp.as_pg();
  perform pg_temp.chk('a visit of a cancelled warranty cannot come back', e like '%was cancelled%', e);

  -- ---------- AC7: re-running the fill and pairing adds nothing ----------
  select count(*), count(covered_by_commitment_id) into n, n2 from service_commitments;
  for x in select id from warranties where org_id = v_org and voided_at is null loop perform public._service_commitment_fill(null, x.id); end loop;
  for x in select id from amc_contracts where org_id = v_org and cancelled_at is null loop perform public._service_commitment_fill(x.id, null); perform public._service_commitment_pair(x.id); end loop;
  for x in select a.ticket_id, a.scheduled_at from appointments a where a.org_id = v_org loop perform public._service_commitment_sync(x.ticket_id, x.scheduled_at); end loop;
  perform pg_temp.chk('AC7 running the backfill steps again adds no promise and no pairing',
    (select count(*) = n and count(covered_by_commitment_id) = n2 from service_commitments));
  -- the live case: job cards were deleted, then the backfill rebuilds the schedule and pairs it
  r := pg_temp.sale(v_master, v_org, v_c3, jsonb_build_object('spare_items', '[]'::jsonb, 'discount_percent', 0, 'payment_method', 'cash',
        'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true)), 'amc', jsonb_build_object('product_id', v_ro, 'plan_id', v_plan)));
  perform pg_temp.commit_now();
  select c.id into v_k from amc_contracts c where c.customer_id = v_c3 and c.invoice_id is not null and c.id in (select s.contract_id from service_commitments s join service_commitments q on q.covered_by_commitment_id = s.id);
  v_w := (r -> 'warranty_ids' ->> 0)::uuid;
  create temp table old_dates as select contract_id is null as w, visit_no, original_due_date from service_commitments where contract_id = v_k or warranty_id = v_w;
  delete from service_tickets where contract_id = v_k or warranty_id = v_w;
  delete from service_commitments where contract_id = v_k or warranty_id = v_w;
  perform public._service_commitment_fill(null, v_w); perform public._service_commitment_fill(v_k, null); perform public._service_commitment_pair(v_k);
  perform pg_temp.chk('AC7 a contract and warranty with no jobs left get the same dates back, 3 paired, no job created',
    v_k is not null and (select count(*) from old_dates) = 8
    and not exists (select w, visit_no, original_due_date from old_dates except select contract_id is null, visit_no, original_due_date from service_commitments where contract_id = v_k or warranty_id = v_w)
    and (select count(covered_by_commitment_id) = 3 and count(ticket_id) = 0 from service_commitments where contract_id = v_k or warranty_id = v_w), coalesce(r ->> 'error', ''));

  -- ---------- a ledger problem never blocks the job; a customer can still be removed ----------
  select id, ticket_id into v_id, v_t from service_commitments s where contract_id = (select id from amc_contracts where customer_id = v_c4) and visit_no = 1;
  perform pg_temp.commit_now();  -- deferred triggers must have run before the table can be altered
  alter table service_commitments add constraint boom check (status <> 'completed') not valid;
  update service_tickets set status = 'completed' where id = v_t;
  perform pg_temp.chk('a ledger error does not stop a completion and the master is alerted',
    (select status = 'completed' from service_tickets where id = v_t) and exists (select 1 from notifications where org_id = v_org and type = 'service_ledger_error' and ref_id = v_t));
  perform pg_temp.chk('no other ledger error happened in this whole run', (select count(*) from notifications where org_id = v_org and type = 'service_ledger_error') = 1,
    coalesce((select string_agg(body, ' ; ') from notifications where org_id = v_org and type = 'service_ledger_error' and ref_id <> v_t), ''));
  alter table service_commitments drop constraint boom;
  -- v_c5 has no bill (a customer with bills cannot be deleted at all)
  select s.id into v_id from service_commitments s join warranties w on w.id = s.warranty_id where w.customer_id = v_c5 and s.visit_no = 1;
  perform pg_temp.as_user(v_ops); perform public.reschedule_service_visit(v_id, v_wd, 'Moved once'); perform pg_temp.as_pg(); perform pg_temp.commit_now();
  select count(*) into n from service_commitment_delays where commitment_id = v_id;
  e := pg_temp.err(format('delete from customers where id = %L', v_c5));
  perform pg_temp.chk('deleting a customer removes its ledger and move log with it', e = 'no error' and n = 1
    and not exists (select 1 from service_commitments where id = v_id) and not exists (select 1 from service_commitment_delays where commitment_id = v_id), e);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
