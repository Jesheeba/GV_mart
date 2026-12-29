-- DB tests for 20270402100000_service_booking_gate (build-docs/features/amc-booking-gate.md AC1-AC6, amc-call-outcomes.md service part,
-- change map B1-B8). Needs the rehearsal prelude. Ends in RAISE (rolls back).
create function pg_temp.commit_now() returns void language plpgsql as $f$
begin set constraints all immediate; set constraints all deferred; end $f$;
create function pg_temp.try(p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare e text := 'no error';
begin
  perform pg_temp.as_user(p_uid);
  begin execute p_sql; exception when others then e := sqlerrm; end;
  perform pg_temp.as_pg(); return e;
end $f$;
create function pg_temp.amc(p_org uuid, p_cust uuid, p_prod uuid, p_plan uuid, p_end date) returns uuid language plpgsql as $f$
declare v uuid;
begin
  insert into amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date, status) values (p_org, p_cust, p_prod, p_plan, p_end - 365, p_end, 'active') returning id into v;
  return v;
end $f$;

-- a service call result: pg_temp.call(user, visit, 'outcome', 'extra args')
create function pg_temp.call(p_uid uuid, p_v uuid, p_o text, p_more text default '') returns text language plpgsql as $f$
declare e text;
begin
  e := pg_temp.try(p_uid, format('select public.log_service_call(%L::uuid, %L%s)', p_v, p_o, case when p_more = '' then '' else ', ' || p_more end));
  perform pg_temp.commit_now(); return e;
end $f$;
-- the approval as a user: returns its answer, or {"error": ...}
create function pg_temp.book(p_uid uuid, p_v uuid, p_d date, p_from text, p_to text, p_tech uuid default null, p_reason text default null) returns jsonb language plpgsql as $f$
declare j jsonb;
begin
  perform pg_temp.as_user(p_uid);
  begin j := public.approve_service_visit(p_v, p_d, p_from::time, p_to::time, p_tech, p_reason); exception when others then j := jsonb_build_object('error', sqlerrm); end;
  perform pg_temp.as_pg(); perform pg_temp.commit_now(); return j;
end $f$;

do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_ops uuid; s1 uuid; s2 uuid; v_other uuid; v_cu uuid; p1 uuid; p2 uuid; t1 uuid; t2 uuid; v_brand uuid; v_model uuid; v_ro uuid; v_plan uuid;
  c uuid[] := '{}'; v uuid[] := '{}'; x uuid; w uuid; y uuid; tk uuid; ap uuid; j jsonb; e text; n int; n2 int; i int; t record; r record;
  today date := (now() at time zone 'Asia/Kolkata')::date; d1 date; d2 date; d3 date; far date;
begin
  insert into organizations (name) values ('__TEST_gate') returning id into v_org;
  insert into organizations (name) values ('__TEST_gate other') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org); v_ops := pg_temp.mkuser('operation_admin', v_org); s1 := pg_temp.mkuser('sales_admin', v_org); s2 := pg_temp.mkuser('sales_admin', v_org);
  v_other := pg_temp.mkuser('master', v_org2); v_cu := pg_temp.mkuser('customer', v_org); p1 := pg_temp.mkuser('technician', v_org); p2 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, p1, true) returning id into t1;
  insert into technicians (org_id, profile_id, is_active) values (v_org, p2, true) returning id into t2;
  d1 := public.lead_next_working_day(v_org, today); d2 := public.lead_next_working_day(v_org, d1); d3 := public.lead_next_working_day(v_org, d2);
  far := public._visit_working_day(v_org, today + 40);
  for i in 1..20 loop
    insert into customers (org_id, name, mobile) values (v_org, '__TEST_ g' || i, '55505000' || lpad(i::text, 2, '0')) returning id into x; c := c || x;
  end loop;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price, warranty_months) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000, 12) returning id into v_ro;
  insert into amc_plans (org_id, name, years, price, price_per_year, visits_per_year) values (v_org, '__TEST_ Silver', 1, 1099, 1099, 4) returning id into v_plan;
  -- 16 AMCs whose first visit is tomorrow (next working day); no job yet
  for i in 1..16 loop
    insert into amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date, status) values (v_org, c[i], v_ro, v_plan, d1, d1 + 365, 'active') returning id into x;
    perform pg_temp.commit_now();
    select id into y from service_commitments where contract_id = x and visit_no = 1; v := v || y;
  end loop;
  perform pg_temp.chk('N1 a visit in the next days gets its call at once, later visits do not', (select count(*) from tasks where org_id = v_org and ref_type = 'service_visit') = 16
    and (select due_date = d1 and assignee_id in (s1, s2) from tasks where ref_id = v[1]));
  update tasks set assignee_id = s1 where org_id = v_org;

  -- ---------- AC4: nobody is sent before the approval ----------
  perform pg_temp.as_user(v_ops); tk := public.create_service_visit_job(v[1]); perform pg_temp.as_pg(); perform pg_temp.commit_now();
  select id into ap from appointments where ticket_id = tk;
  perform pg_temp.chk('AC4 the job is made without a technician and without an alert', (select technician_id is null from appointments where id = ap) and not exists (select 1 from notifications where org_id = v_org and type = 'ticket_unassigned'));
  j := public._auto_assign_ticket_internal(tk, v_org, true);
  perform pg_temp.chk('AC4 the engine says: awaiting confirmation', j ->> 'reason_key' = 'service.assign.awaitingConfirmation', j::text);
  perform pg_temp.as_user(v_ops); j := public.auto_assign_ticket(tk); perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 also from the Auto-assign button', j ->> 'reason_key' = 'service.assign.awaitingConfirmation');
  perform public.assign_due_amc_visits();
  update appointments set scheduled_at = now() where id = ap;  -- due now: the technician checks in and pulls
  insert into attendance (org_id, technician_id, date, check_in_at) values (v_org, t1, today, now());
  j := public._auto_assign_next_ticket_to_technician(v_org, t1); perform pg_temp.commit_now();
  perform pg_temp.chk('B8 daily job, reschedule and check-in pull leave it alone', (select technician_id is null from appointments where id = ap) and j ->> 'reason_key' = 'service.assign.noneWaiting', j::text);
  perform public.resolve_stale_bookings(v_org) from (select set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true)) q; perform set_config('request.jwt.claims', '', true);
  perform pg_temp.chk('AC1 no tap: the call stays open, no second follow-up alert', (select status = 'open' from tasks where ref_id = v[1]) and not exists (select 1 from notifications where org_id = v_org and type = 'booking_needs_followup'));
  -- another job type, same moment
  insert into service_tickets (org_id, customer_id, product_id, name_of_complaint, type, priority, status, channel) values (v_org, c[17], v_ro, '__TEST_ leak', 'paid', 'normal', 'open', 'walk_in') returning id into x;
  insert into appointments (org_id, ticket_id, mode, scheduled_at, status) values (v_org, x, 'datetime', now(), 'scheduled');
  j := public._auto_assign_next_ticket_to_technician(v_org, t1);
  perform pg_temp.chk('AC6 a paid job is still pulled', (j ->> 'assigned')::boolean, j::text);
  insert into service_tickets (org_id, customer_id, product_id, name_of_complaint, type, priority, status, channel) values (v_org, c[18], v_ro, '__TEST_ noise', 'warranty', 'normal', 'open', 'walk_in') returning id into x;
  insert into appointments (org_id, ticket_id, mode, scheduled_at, status) values (v_org, x, 'datetime', public._visit_start_ts(v_org, d3), 'scheduled');
  j := public._auto_assign_ticket_internal(x, v_org, true);
  perform pg_temp.chk('AC6 a complaint under warranty is still assigned by itself', (j ->> 'assigned')::boolean, j::text);

  -- ---------- AC3: the approval ----------
  j := pg_temp.book(s2, v[2], d1, '10:00', '12:00', t1);
  perform pg_temp.chk('AC3 only the person with the call, operations or master', j ->> 'error' like '%Only the person this call belongs to%', j::text);
  perform pg_temp.chk('AC3 another organisation: not found', pg_temp.book(v_other, v[2], d1, '10:00', '12:00') ->> 'error' like '%not found%');
  perform pg_temp.chk('AC3 yesterday refused', pg_temp.book(s1, v[2], today - 1, '10:00', '12:00') ->> 'error' like '%today or a later date%');
  perform pg_temp.chk('AC3 end before start refused', pg_temp.book(s1, v[2], d1, '12:00', '10:00') ->> 'error' like '%start time%');
  perform pg_temp.chk('AC3 another date needs a reason', pg_temp.book(s1, v[2], d2, '10:00', '12:00') ->> 'error' like '%reason%');
  perform pg_temp.chk('AC3 a refused approval leaves nothing', (select booking_status = 'waiting' and ticket_id is null and current_due_date = d1 from service_commitments where id = v[2]));
  j := pg_temp.book(s1, v[2], d1, '10:00', '12:00', t1);
  select a.*, st.status as ticket_status into r from service_commitments s join service_tickets st on st.id = s.ticket_id join appointments a on a.ticket_id = st.id where s.id = v[2];
  perform pg_temp.chk('AC3 date, time and technician are set together', (j ->> 'approved')::boolean and (j ->> 'assigned')::boolean and r.technician_id = t1 and r.ticket_status = 'assigned'
    and r.scheduled_at = (d1 + time '10:00') at time zone 'Asia/Kolkata' and r.available_to = '12:00', j::text);
  select * into t from tasks where ref_id = v[2];
  perform pg_temp.chk('AC3 the same task is now with the technician', t.assignee_id = p1 and t.status = 'open' and t.due_date = d1 and (select count(*) = 1 from tasks where ref_id = v[2]));
  perform pg_temp.chk('AC3 the technician gets one message, the office none', (select count(*) = 1 from notifications where user_id = p1 and ref_id in (t.id, r.id)) and not exists (select 1 from notifications where user_id = v_ops and ref_id = t.id));
  perform pg_temp.chk('AC3 who approved is kept, and is in the history', (select booking_status = 'confirmed' and confirmed_by = s1 from service_commitments where id = v[2]) and exists (select 1 from task_logs where task_id = t.id and kind = 'call' and to_value = 'confirmed'));
  j := pg_temp.book(v_ops, v[2], d1, '14:00', '15:00');
  perform pg_temp.chk('AC3 the second approval hears who did it', j ->> 'error' like '%already booked%', j::text);
  j := pg_temp.book(v_ops, v[3], d2, '10:30', '12:00', t1, 'Customer asked');
  perform pg_temp.chk('AC3 another date with a reason: moved and in the delay log', (j ->> 'approved')::boolean and (select current_due_date = d2 and original_due_date = d1 from service_commitments where id = v[3])
    and exists (select 1 from service_commitment_delays where commitment_id = v[3] and reason = 'Customer asked' and to_date = d2), j::text);
  j := pg_temp.book(v_master, v[4], d1, '10:15', '12:00', t1);
  perform pg_temp.chk('AC3 technician busy: same warning, nothing half saved', not (j ->> 'approved')::boolean and j ->> 'reason_key' = 'service.assign.technicianBusy'
    and (select booking_status = 'waiting' and ticket_id is null from service_commitments where id = v[4]) and (select assignee_id = s1 from tasks where ref_id = v[4]), j::text);
  insert into technician_availability (org_id, technician_id, date, status) values (v_org, t2, d1, 'leave');
  j := pg_temp.book(v_master, v[4], d1, '15:00', '16:00', t2);
  perform pg_temp.chk('AC3 technician on leave', j ->> 'reason_key' = 'service.assign.onLeave', j::text);
  j := pg_temp.book(v_master, v[4], d1, '15:00', '16:30');
  perform pg_temp.chk('AC3 Automatic picks a free one (not the one on leave); the master needs no hand-over first', (j ->> 'assigned')::boolean and (select assignee_id = p1 from tasks where ref_id = v[4]), j::text);
  j := pg_temp.book(s1, v[5], far, '10:00', '11:00', null, 'Travelling');
  perform pg_temp.chk('AC3 Automatic, weeks ahead: booked, technician later', (j ->> 'approved')::boolean and not (j ->> 'assigned')::boolean and j ->> 'reason_key' = 'service.assign.notYetDue'
    and (select booking_status = 'confirmed' from service_commitments where id = v[5]) and (select assignee_id = v_ops and due_date = far from tasks where ref_id = v[5]), j::text);
  perform public.assign_due_amc_visits(now() + interval '36 days');
  select ticket_id into tk from service_commitments where id = v[5]; update settings set amc_assign_window_days = 60 where org_id = v_org;
  perform public.assign_due_amc_visits(); perform pg_temp.commit_now(); update settings set amc_assign_window_days = 7 where org_id = v_org;
  perform pg_temp.chk('AC3 and the daily job gives it a technician in time', (select technician_id is not null from appointments where ticket_id = tk) and (select assignee_id in (p1, p2) from tasks where ref_id = v[5]));

  -- by hand on the Service page = approval
  update appointments set scheduled_at = (d2 + time '15:00') at time zone 'Asia/Kolkata' where id = ap; perform pg_temp.commit_now();
  e := pg_temp.try(v_ops, format('select public.assign_ticket_technician(%L, %L)', ap, t2)); perform pg_temp.commit_now();
  perform pg_temp.chk('AC4 a technician picked on the Service page counts as the approval', e = 'no error' and (select booking_status = 'confirmed' and confirmed_by = v_ops from service_commitments where id = v[1]) and (select assignee_id = p2 from tasks where ref_id = v[1]), e);
  perform pg_temp.chk('AC4 the old rule stays: a sales person cannot assign there', pg_temp.try(s1, format('select public.assign_ticket_technician(%L, %L)', ap, t1)) like '%only master or operation_admin%');
  perform pg_temp.chk('G the task of a booked visit is not given away by hand', pg_temp.try(v_ops, format('update tasks set assignee_id = %L where ref_id = %L', s1, v[1])) like '%change the technician on the job%');
  perform pg_temp.chk('G a call is not given to a technician by hand', pg_temp.try(v_ops, format('update tasks set assignee_id = %L where ref_id = %L', p1, v[6])) like '%sales person%');

  -- passed back / moved
  update appointments set technician_id = null where id = ap; update service_tickets set status = 'open' where id = (select ticket_id from appointments where id = ap); perform pg_temp.commit_now();
  perform pg_temp.chk('R1 technician taken off: still booked, the operations manager has it', (select booking_status = 'confirmed' from service_commitments where id = v[1]) and (select assignee_id = v_ops from tasks where ref_id = v[1]));
  j := public._auto_assign_ticket_internal((select ticket_id from appointments where id = ap), v_org, true); perform pg_temp.commit_now();
  perform pg_temp.chk('R1 and the engine may give it to another technician', (j ->> 'assigned')::boolean, j::text);
  update appointments set technician_id = null where id = ap; update service_tickets set status = 'open' where id = (select ticket_id from appointments where id = ap); perform pg_temp.commit_now();
  e := pg_temp.try(v_ops, format('select public.reschedule_service_visit(%L, %L, ''rain'')', v[1], d3)); perform pg_temp.commit_now();
  perform pg_temp.chk('R2 moved without a technician: confirm again', e = 'no error' and (select booking_status = 'waiting' from service_commitments where id = v[1]) and (select technician_id is null from appointments where id = ap), e);
  e := pg_temp.try(v_ops, format('select public.reschedule_service_visit(%L, %L, ''rain'')', v[2], d3)); perform pg_temp.commit_now();
  perform pg_temp.chk('R3 moved with a technician: stays booked, the task moves', e = 'no error' and (select booking_status = 'confirmed' from service_commitments where id = v[2]) and (select assignee_id = p1 and due_date = d3 from tasks where ref_id = v[2]), e);
  update service_tickets set status = 'completed' where id = (select ticket_id from service_commitments where id = v[3]); perform pg_temp.commit_now();
  perform pg_temp.chk('AC3 job done: visit and task close', (select status = 'completed' from service_commitments where id = v[3]) and (select status = 'done' from tasks where ref_id = v[3]));

  -- ---------- B: Book now ----------
  select count(*) into n from notifications where org_id = v_org;
  e := public.mark_visit_call_ready(v[6]);
  perform pg_temp.chk('B1 a tap: call ready, on today''s list, date unchanged, no technician', e = 'marked' and (select booking_status = 'call_ready' and current_due_date = d1 and ticket_id is null from service_commitments where id = v[6])
    and (select due_date = today and priority = 'urgent' and assignee_id = s1 from tasks where ref_id = v[6]), e);
  for i in 1..4 loop e := public.mark_visit_call_ready(v[6]); end loop;
  perform pg_temp.chk('B2 five taps: one alert, one task', e = 'call_ready' and (select count(*) from notifications where org_id = v_org) = n + 1 and (select count(*) = 1 from tasks where ref_id = v[6]));
  perform pg_temp.chk('B3 a tap after the approval changes nothing', public.mark_visit_call_ready(v[2]) = 'confirmed' and (select assignee_id = p1 from tasks where ref_id = v[2]));
  perform pg_temp.chk('B4 a tap on a finished visit changes nothing', public.mark_visit_call_ready(v[3]) = 'closed' and (select status = 'done' from tasks where ref_id = v[3]));
  perform pg_temp.chk('B5 tapped by mistake needs a note', pg_temp.call(s1, v[6], 'tap_mistake') like '%Write a note%');
  e := pg_temp.call(s1, v[6], 'tap_mistake', '''pressed by the child''');
  perform pg_temp.chk('B5 back to waiting, on the visit''s own day, note kept', e = 'no error' and (select booking_status = 'waiting' from service_commitments where id = v[6]) and (select due_date = d1 from tasks where ref_id = v[6])
    and exists (select 1 from task_logs l join tasks z on z.id = l.task_id where z.ref_id = v[6] and l.to_value = 'tap_mistake' and l.note like '%child%'), e);
  perform pg_temp.chk('B5 only after a tap', pg_temp.call(s1, v[6], 'tap_mistake', '''x''') like '%did not ask%');
  perform public.mark_visit_call_ready(v[6]); j := pg_temp.book(s1, v[6], d2, '09:30', '10:30', t2, 'Better for customer');
  perform pg_temp.chk('B1 after the tap the same approval', (j ->> 'assigned')::boolean and (select booking_status = 'confirmed' from service_commitments where id = v[6]), j::text);

  -- ---------- call results ----------
  perform pg_temp.chk('C1 unknown result refused', pg_temp.call(s1, v[7], 'maybe') like '%Choose a call result%');
  perform pg_temp.chk('C1 call back needs date and time', pg_temp.call(s1, v[7], 'call_back') like '%today or a later%' and pg_temp.call(s1, v[7], 'call_back', format('p_date => %L', d1)) like '%time to call back%');
  perform pg_temp.chk('C1 another day needs a note and a different day', pg_temp.call(s1, v[7], 'another_day', format('p_date => %L', d2)) like '%Write a note%' and pg_temp.call(s1, v[7], 'another_day', format('''x'', %L', d1)) like '%different day%');
  perform pg_temp.chk('C1 not in town needs a date, give to a person', pg_temp.call(s1, v[7], 'not_in_town') like '%today or a later%' and pg_temp.call(s1, v[7], 'give_to', '''x''') like '%another person%');
  perform pg_temp.chk('C1 already serviced: not a day ahead', pg_temp.call(s1, v[7], 'already_serviced', format('''x'', %L', d1)) like '%day the service was done%');
  perform pg_temp.chk('C1 nothing to accept', pg_temp.call(v_ops, v[7], 'accept') like '%nothing to confirm%');
  perform pg_temp.chk('C1 refused results changed nothing', (select last_outcome is null from service_commitments where id = v[7]) and not exists (select 1 from task_logs l join tasks z on z.id = l.task_id where z.ref_id = v[7] and l.kind = 'call'));
  e := pg_temp.call(s1, v[7], 'call_back', format('p_date => %L, p_time => ''11:00''', d2));
  perform pg_temp.chk('C2 call back: the call moves, the visit does not', e = 'no error' and (select due_date = d2 and due_at = (d2 + time '11:00') at time zone 'Asia/Kolkata' from tasks where ref_id = v[7]) and (select current_due_date = d1 from service_commitments where id = v[7]), e);
  e := pg_temp.call(s1, v[7], 'another_day', format('''wedding'', %L', d3));
  perform pg_temp.chk('C2 another day: visit and call move, logged as a delay', e = 'no error' and (select due_date = d3 and due_at is null and assignee_id = s1 from tasks where ref_id = v[7]) and exists (select 1 from service_commitment_delays where commitment_id = v[7] and to_date = d3 and reason = 'wedding'), e);
  e := pg_temp.call(s1, v[8], 'not_in_town', format('p_date => %L', far));
  perform pg_temp.chk('C2 not in town until', e = 'no error' and (select current_due_date = far from service_commitments where id = v[8]) and (select due_date = far from tasks where ref_id = v[8]), e);
  for i in 1..3 loop e := pg_temp.call(s1, v[9], 'no_answer'); end loop;
  perform pg_temp.chk('C3 three times no answer: next working day, one alert', e = 'no error' and (select due_date = d1 and status = 'open' from tasks where ref_id = v[9]) and (select count(*) = 1 from notifications where org_id = v_org and type = 'amc_no_answer'), e);
  e := pg_temp.call(s1, v[9], 'give_to', format('''knows her'', p_assignee_id => %L', s2));
  perform pg_temp.chk('C2 given to another person', e = 'no error' and (select assignee_id = s2 from tasks where ref_id = v[9]) and pg_temp.call(s1, v[9], 'no_answer') like '%Only the person%', e);
  e := pg_temp.call(s2, v[9], 'wrong_number', '''new number needed''');
  perform pg_temp.chk('C2 wrong number: operations manager, today; the count starts again', e = 'no error' and (select assignee_id = v_ops and due_date = today from tasks where ref_id = v[9]) and (select no_answer_count = 0 from service_commitments where id = v[9]), e);

  e := pg_temp.call(s1, v[10], 'already_serviced', format('''done with the repair'', %L', today - 2));
  perform pg_temp.chk('C2 already serviced: waits for the operations manager', e = 'no error' and (select status = 'pending' and proposed_outcome = 'already_serviced' from service_commitments where id = v[10]) and (select assignee_id = v_ops from tasks where ref_id = v[10]), e);
  perform pg_temp.chk('C2 a sales person cannot confirm it', pg_temp.call(s1, v[10], 'accept') like '%Only the person%');
  e := pg_temp.call(v_ops, v[10], 'accept');
  perform pg_temp.chk('C2 confirmed: visit done on that day, task closed', e = 'no error' and (select status = 'completed' and actual_service_date = today - 2 from service_commitments where id = v[10]) and (select status = 'done' from tasks where ref_id = v[10]), e);
  e := pg_temp.call(s1, v[11], 'not_wanted', '''sold the RO'''); perform pg_temp.chk('C2 refuse needs a note', pg_temp.call(v_ops, v[11], 'refuse') like '%Write a note%');
  e := pg_temp.call(v_ops, v[11], 'refuse', '''please ask again''');
  perform pg_temp.chk('C2 not confirmed: back to the person who reported it, today', e = 'no error' and (select proposed_outcome is null and status = 'pending' from service_commitments where id = v[11]) and (select assignee_id = s1 and due_date = today from tasks where ref_id = v[11]), e);
  j := pg_temp.book(v_ops, v[12], d3, '14:00', '15:00', t2, 'x'); select ticket_id into tk from service_commitments where id = v[12];
  perform pg_temp.chk('C2 a booked visit: no call back', pg_temp.call(v_ops, v[12], 'call_back', format('p_date => %L, p_time => ''11:00''', d3)) like '%already booked%', j::text);
  e := pg_temp.call(v_master, v[12], 'not_wanted', '''moved away''');
  perform pg_temp.chk('C2 the master closes it at once: job, visit and task cancelled, other visits stay', e = 'no error' and (select status = 'cancelled' from service_tickets where id = tk) and (select status = 'cancelled' from service_commitments where id = v[12])
    and (select status = 'cancelled' from tasks where ref_id = v[12]) and (select count(*) = 3 from service_commitments s where s.contract_id = (select contract_id from service_commitments where id = v[12]) and s.status = 'pending'), e);
  j := pg_temp.book(v_ops, v[13], d3, '15:30', '16:30', t2, 'x'); select ticket_id into tk from service_commitments where id = v[13];
  e := pg_temp.call(v_ops, v[13], 'already_serviced', format('''done yesterday'', %L', today - 1));
  perform pg_temp.chk('C2 already serviced with an open job: job cancelled, visit done', e = 'no error' and (select status = 'cancelled' from service_tickets where id = tk) and (select status = 'completed' from service_commitments where id = v[13]) and (select status = 'done' from tasks where ref_id = v[13]), e);
  j := pg_temp.book(v_ops, v[14], d3, '11:30', '12:30', t2, 'x'); update service_tickets set status = 'in_progress' where id = (select ticket_id from service_commitments where id = v[14]);
  perform pg_temp.chk('C2 a job already started cannot be changed by a call', pg_temp.call(v_ops, v[14], 'not_wanted', '''x''') like '%already started%', j::text);

  -- ---------- pair, night, overdue ----------
  insert into warranties (org_id, customer_id, product_id, start_date, expiry_date) values (v_org, c[19], v_ro, d1 - 91, d1 + 274) returning id into w;
  insert into amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date, status) values (v_org, c[19], v_ro, v_plan, d1, d1 + 365, 'active') returning id into x; perform pg_temp.commit_now();
  select id, covered_by_commitment_id into r from service_commitments where warranty_id = w and covered_by_commitment_id is not null order by visit_no limit 1;
  j := pg_temp.book(v_ops, r.id, (select current_due_date from service_commitments where id = r.covered_by_commitment_id), '12:30', '13:30', null);
  perform pg_temp.chk('X7 AMC + Warranty: one approval, one job for both', (j ->> 'approved')::boolean and (select count(distinct ticket_id) = 1 and count(ticket_id) = 2 from service_commitments where id in (r.id, r.covered_by_commitment_id)), j::text);
  update profiles set is_active = false where id = p2;
  select count(*) into n from tasks where org_id = v_org; j := public._amc_daily_run(v_org, d1);
  perform pg_temp.chk('N2 at night booked visits get no call and stay with the job', j ->> 'error' is null and not exists (select 1 from tasks z join service_commitments s on s.id = z.ref_id where z.org_id = v_org and z.status = 'open' and s.booking_status = 'confirmed' and z.assignee_id in (s1, s2)), j::text);
  j := public._amc_daily_run(v_org, d3 + 3);
  perform pg_temp.chk('AC1 not approved: carried over, still red', (select rolled_count > 0 and agreed_due_date = d1 and due_date > d1 from tasks where ref_id = v[15]), j::text);

  -- ---------- what the window shows, rights ----------
  perform pg_temp.as_user(s2); j := public.get_service_visit(v[2]); perform pg_temp.as_pg();
  perform pg_temp.chk('G staff see the visit', j ->> 'customer_name' = '__TEST_ g2' and j ->> 'booking_status' = 'confirmed' and j ->> 'technician_name' is not null and (j ->> 'visit_total')::int = 4 and j ->> 'kind' = 'amc', j::text);
  perform pg_temp.as_user(p1); j := public.get_service_visit(v[2]); e := public.get_service_visit(v[15])::text; perform pg_temp.as_pg();
  perform pg_temp.chk('G a technician sees only the visits of their jobs', j is not null and e is null);
  perform pg_temp.as_user(v_cu); j := public.get_service_visit(v[2]); perform pg_temp.as_pg(); perform pg_temp.as_user(v_other); e := public.get_service_visit(v[2])::text; perform pg_temp.as_pg();
  perform pg_temp.chk('C7 customer and other organisation see nothing', j is null and e is null);
  perform pg_temp.chk('C7 a technician and a customer cannot save results', pg_temp.call(p1, v[15], 'no_answer') like '%Only the person%' and pg_temp.call(v_cu, v[15], 'no_answer') like '%Only the person%');
  perform pg_temp.chk('C7 the tap is for the server only; helpers are closed; anon has nothing', not has_function_privilege('authenticated', 'public.mark_visit_call_ready(uuid)', 'execute') and has_function_privilege('service_role', 'public.mark_visit_call_ready(uuid)', 'execute')
    and not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_visit_awaits_booking', '_assign_ticket_technician_internal', '_visit_task_person', '_move_service_visit', '_create_service_visit_job', '_service_visit_for_call', '_log_visit_call', '_close_service_visit', '_amc_service_task') and has_function_privilege('authenticated', p.oid, 'execute'))
    and not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('approve_service_visit', 'log_service_call', 'get_service_visit') and has_function_privilege('anon', p.oid, 'execute')));
  perform pg_temp.chk('no hidden errors', not exists (select 1 from notifications where org_id = v_org and type = 'service_ledger_error'), coalesce((select string_agg(body, ' / ') from notifications where org_id = v_org and type = 'service_ledger_error'), ''));
  raise exception 'RESULTS%', E'\n' || (select string_agg(z.line, E'\n' order by z.n) from pg_temp.res z);
end $t$;
