-- DB tests for 20270222100000_ticket_numbers (build-docs/features/ticket-numbers.md; AC numbers match it).
-- Order in ONE request: rehearsal helpers (res/chk/mkuser/as_user/as_pg) -> ticket_numbers.pre.sql -> migration -> this.
-- Ends in RAISE, so everything rolls back.
do $t$
declare
  v_org uuid; v_org2 uuid; v_ops uuid; v_c uuid; v_c2 uuid;
  v_a uuid; v_b uuid; v_x uuid; v_n int; v_m int; v_err text; v_cu uuid; r jsonb;
begin
  -- AC2 backfill of real data: numbered 1..N per org in created_at, id order; no side effects; triggers restored
  perform pg_temp.chk('AC2 no ticket without a number', not exists (select 1 from service_tickets where ticket_no is null));
  perform pg_temp.chk('AC2 numbers = creation order per org',
    not exists (select 1 from (select ticket_no, row_number() over (partition by org_id order by created_at, id) rn from service_tickets) s where s.ticket_no <> s.rn));
  perform pg_temp.chk('AC2 counter = highest number per org',
    not exists (select 1 from (select org_id, max(ticket_no) mx from service_tickets group by org_id) m
                left join doc_counters c on c.org_id = m.org_id and c.kind = 'ticket' and c.period = ''
                where c.last_no is distinct from m.mx));
  perform pg_temp.chk('AC2 backfill wrote no audit rows / WhatsApp rows and left updated_at alone',
    (select audit_n from pre_counts) = (select count(*) from audit_log where table_name = 'service_tickets')
    and (select outbox_n from pre_counts) = (select count(*) from whatsapp_outbox)
    and (select max_updated from pre_counts) is not distinct from (select max(updated_at) from service_tickets)
    and (select tickets_n from pre_counts) = (select count(*) from service_tickets));
  perform pg_temp.chk('AC2 every old trigger back in its previous enabled state',
    not exists (select 1 from pre_trg p left join pg_trigger t on t.tgrelid = 'public.service_tickets'::regclass and t.tgname = p.tgname
                where t.tgenabled::text is distinct from p.tgenabled));

  insert into organizations (name) values ('__TEST_ticket_no') returning id into v_org;
  insert into organizations (name) values ('__TEST_ticket_no_2') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ tn c1', '5551400201') returning id into v_c;
  insert into customers (org_id, name, mobile) values (v_org2, '__TEST_ tn c2', '5551400202') returning id into v_c2;

  -- AC1 first tickets of a new org: 1, 2; a value sent in is ignored (AC4)
  insert into service_tickets (org_id, customer_id) values (v_org, v_c) returning id into v_a;
  insert into service_tickets (org_id, customer_id, ticket_no) values (v_org, v_c, 999) returning id into v_b;
  perform pg_temp.chk('AC1 new org starts at 1, next is 2',
    (select ticket_no from service_tickets where id = v_a) = 1 and (select ticket_no from service_tickets where id = v_b) = 2);
  perform pg_temp.chk('AC4 ticket_no sent in the insert is ignored', (select ticket_no from service_tickets where id = v_b) = 2);

  -- AC1 other org has its own series
  insert into service_tickets (org_id, customer_id) values (v_org2, v_c2) returning id into v_x;
  perform pg_temp.chk('AC1 each org has its own series', (select ticket_no from service_tickets where id = v_x) = 1);

  -- AC1 direct insert by ops staff (RLS path, not a definer function)
  perform pg_temp.as_user(v_ops);
  begin
    insert into service_tickets (org_id, customer_id) values (v_org, v_c) returning id into v_x; v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 ops staff insert gets the next number (3)', v_err is null and (select ticket_no from service_tickets where id = v_x) = 3, coalesce(v_err, ''));

  -- AC1 several rows in one statement get distinct consecutive numbers
  insert into service_tickets (org_id, customer_id) select v_org, v_c from generate_series(1, 3);
  perform pg_temp.chk('AC1 multi-row insert -> 4, 5, 6',
    (select array_agg(ticket_no order by ticket_no) from service_tickets where org_id = v_org) = array[1, 2, 3, 4, 5, 6]);

  -- AC3 a failed insert leaves no gap
  begin
    insert into service_tickets (org_id, customer_id) values (v_org, v_c);
    raise exception 'force rollback';
  exception when others then null;
  end;
  insert into service_tickets (org_id, customer_id) values (v_org, v_c) returning id into v_x;
  perform pg_temp.chk('AC3 rolled-back insert leaves no gap (next is 7)', (select ticket_no from service_tickets where id = v_x) = 7);

  -- AC4 the number can't be changed; other columns still can
  begin
    update service_tickets set ticket_no = 50 where id = v_a; v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.chk('AC4 changing ticket_no refused', v_err like '%cannot be changed%' and (select ticket_no from service_tickets where id = v_a) = 1, coalesce(v_err, 'no error'));
  update service_tickets set priority = 'urgent' where id = v_a;
  perform pg_temp.chk('AC4 other updates still work', (select priority::text from service_tickets where id = v_a) = 'urgent');
  perform pg_temp.chk('AC4 duplicate number refused by unique key',
    exists (select 1 from pg_constraint where conname = 'service_tickets_org_ticket_no_key' and contype = 'u'));

  -- AC5 app roles can't touch the counter
  perform pg_temp.chk('AC5 anon/authenticated have no table rights on doc_counters',
    not has_table_privilege('anon', 'public.doc_counters', 'select,insert,update,delete')
    and not has_table_privilege('authenticated', 'public.doc_counters', 'select,insert,update,delete'));
  perform pg_temp.chk('AC5 anon/authenticated cannot call _next_doc_no / trigger fns',
    not has_function_privilege('anon', 'public._next_doc_no(uuid,text,text)', 'execute')
    and not has_function_privilege('authenticated', 'public._next_doc_no(uuid,text,text)', 'execute')
    and not has_function_privilege('anon', 'public._ticket_assign_no()', 'execute')
    and not has_function_privilege('authenticated', 'public._ticket_assign_no()', 'execute'));
  perform pg_temp.as_user(v_ops);
  begin
    perform public._next_doc_no(v_org, 'ticket', ''); v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  select last_no into v_n from doc_counters where org_id = v_org and kind = 'ticket';
  perform pg_temp.chk('AC5 ops staff call to _next_doc_no refused, counter unchanged (7)', v_err is not null and v_n = 7, coalesce(v_err, 'no error'));
  perform pg_temp.chk('AC5 RLS on doc_counters', (select relrowsecurity from pg_class where oid = 'public.doc_counters'::regclass));

  -- AC6 customer app bookings list: ticket_no in every item; Booking number filter by #n, n and the old code
  v_cu := pg_temp.mkuser('customer', v_org);
  update customers set primary_profile_id = v_cu where id = v_c;
  perform pg_temp.as_user(v_cu);
  r := public.list_my_tickets_filtered(p_limit => 50);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC6 customer list: 7 tickets, every item has its number',
    (r ->> 'total_count')::int = 7 and not exists (select 1 from jsonb_array_elements(r -> 'items') e where e ->> 'ticket_no' is null), r::text);
  perform pg_temp.as_user(v_cu);
  r := public.list_my_tickets_filtered(p_booking_number => '#3');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC6 customer filter #3 -> only ticket 3', (r ->> 'total_count')::int = 1 and (r -> 'items' -> 0 ->> 'ticket_no')::int = 3, r::text);
  perform pg_temp.as_user(v_cu);
  r := public.list_my_tickets_filtered(p_booking_number => left(v_a::text, 8));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC6 customer filter by old 8-char code still finds the ticket',
    exists (select 1 from jsonb_array_elements(r -> 'items') e where (e ->> 'id')::uuid = v_a), r::text);
  perform pg_temp.chk('list_my_tickets_filtered: one overload, authenticated yes, anon no',
    (select count(*) from pg_proc where proname = 'list_my_tickets_filtered') = 1
    and has_function_privilege('authenticated', 'public.list_my_tickets_filtered(date,date,text,ticket_status,amc_status,ticket_type,uuid,text,text,integer,integer)', 'execute')
    and not has_function_privilege('anon', 'public.list_my_tickets_filtered(date,date,text,ticket_status,amc_status,ticket_type,uuid,text,text,integer,integer)', 'execute'));

  -- purging a test org (the real path: audit_log is append-only, so a plain delete is refused) removes its counters
  perform public.purge_test_organisation(v_org2);
  select count(*) into v_m from doc_counters where org_id = v_org2;
  perform pg_temp.chk('test-org purge removes its counters', v_m = 0);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
