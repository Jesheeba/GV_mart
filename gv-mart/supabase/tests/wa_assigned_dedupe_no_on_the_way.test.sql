-- DB tests for 20270304100000_wa_assigned_dedupe_no_on_the_way. Run ONLY after the migration, in the same rolled-back
-- request. Ends in an unconditional RAISE, so everything rolls back. Throwaway __TEST_ organisation; the two real
-- technician ids are only referenced (FK), never changed.
create temp table res (n serial, line text);
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;

do $t$
declare
  v_org uuid; v_cust uuid; v_t uuid; v_t2 uuid; v_appt uuid;
  k_tech constant uuid := 'e4b0986f-54e3-4e6f-a98f-cb20ee5995f9';
  a_tech constant uuid := '48a3dc54-6af7-439a-aaa4-2e6b906c7fcf';
  n int;
begin
  -- shape
  perform pg_temp.chk('on-the-way trigger is gone', not exists (select 1 from pg_trigger where tgrelid = 'public.service_visits'::regclass and tgname = 'service_visits_milestone_notify'));
  perform pg_temp.chk('in-app "technician arrived" notification trigger kept', exists (select 1 from pg_trigger where tgrelid = 'public.service_visits'::regclass and tgname = 'service_visits_customer_milestone_notify'));
  perform pg_temp.chk('ticket INSERT trigger (booked) still there, WHEN clause from 20270303100000 kept',
    exists (select 1 from pg_trigger where tgname = 'service_tickets_milestone_notify' and pg_get_triggerdef(oid) like '%scheduled service%'));
  perform pg_temp.chk('_milestone_ticket_notify: anon/authenticated cannot execute',
    not has_function_privilege('anon', 'public._milestone_ticket_notify()', 'execute') and not has_function_privilege('authenticated', 'public._milestone_ticket_notify()', 'execute'));

  -- fixtures
  insert into organizations (name) values ('__TEST_wa_dedupe') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ wa dedupe', '5550400002') returning id into v_cust;

  insert into service_tickets (org_id, customer_id, name_of_complaint) values (v_org, v_cust, '__TEST_ dedupe') returning id into v_t;
  perform pg_temp.chk('AC1 booked still sent once', (select count(*) from whatsapp_outbox where ref_id = v_t and milestone = 'booked') = 1);
  insert into appointments (org_id, ticket_id, technician_id) values (v_org, v_t, k_tech) returning id into v_appt;

  update service_tickets set status = 'assigned' where id = v_t;
  perform pg_temp.chk('AC2 first assignment: 1 assigned row carrying technician_id',
    (select count(*) from whatsapp_outbox where ref_id = v_t and milestone = 'assigned' and payload ->> 'technician_id' = k_tech::text) = 1);

  -- today's bug: unassigned, then the same technician again
  update service_tickets set status = 'open' where id = v_t;
  update service_tickets set status = 'assigned' where id = v_t;
  select count(*) into n from whatsapp_outbox where ref_id = v_t and milestone = 'assigned';
  perform pg_temp.chk('AC3 same technician again: still 1 assigned row (no repeat)', n = 1, n::text);

  -- a different technician: customer needs the new name
  update service_tickets set status = 'open' where id = v_t;
  update appointments set technician_id = a_tech where id = v_appt;
  update service_tickets set status = 'assigned' where id = v_t;
  select count(*) into n from whatsapp_outbox where ref_id = v_t and milestone = 'assigned';
  perform pg_temp.chk('AC4 different technician: 2nd assigned row', n = 2, n::text);
  perform pg_temp.chk('AC4 2nd row names the new technician', exists (select 1 from whatsapp_outbox where ref_id = v_t and milestone = 'assigned' and payload ->> 'technician_id' = a_tech::text));

  -- back to the first technician: he was already announced on this job -> no repeat
  update service_tickets set status = 'open' where id = v_t;
  update appointments set technician_id = k_tech where id = v_appt;
  update service_tickets set status = 'assigned' where id = v_t;
  select count(*) into n from whatsapp_outbox where ref_id = v_t and milestone = 'assigned';
  perform pg_temp.chk('AC5 back to a technician already announced on this job: no new row', n = 2, n::text);

  -- no technician on the appointment: old behaviour (sends, no dedupe)
  insert into service_tickets (org_id, customer_id, name_of_complaint) values (v_org, v_cust, '__TEST_ no tech') returning id into v_t2;
  update service_tickets set status = 'assigned' where id = v_t2;
  update service_tickets set status = 'open' where id = v_t2;
  update service_tickets set status = 'assigned' where id = v_t2;
  select count(*) into n from whatsapp_outbox where ref_id = v_t2 and milestone = 'assigned';
  perform pg_temp.chk('AC6 no technician found: sends as before (2), no technician_id key', n = 2 and not exists (select 1 from whatsapp_outbox where ref_id = v_t2 and payload ? 'technician_id'), n::text);

  -- visit start: no "on the way"
  insert into service_visits (org_id, ticket_id, technician_id) values (v_org, v_t, k_tech);
  perform pg_temp.chk('AC7 visit start: no on_the_way row', not exists (select 1 from whatsapp_outbox where ref_id in (select id from service_visits where ticket_id = v_t) or (customer_id = v_cust and milestone = 'on_the_way')));

  -- completed still sent
  update service_tickets set status = 'completed' where id = v_t;
  perform pg_temp.chk('AC8 completed still sent once', (select count(*) from whatsapp_outbox where ref_id = v_t and milestone = 'completed') = 1);
  perform pg_temp.chk('AC9 rows keep legacy shape (status sent, ref_type service_ticket)',
    not exists (select 1 from whatsapp_outbox where customer_id = v_cust and (status <> 'sent' or ref_type <> 'service_ticket')));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
