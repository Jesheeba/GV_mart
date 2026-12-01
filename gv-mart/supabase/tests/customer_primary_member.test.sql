-- DB tests for 20270123100000_customer_primary_member. Run in the SAME request as the migration body (no begin/commit);
-- ends in RAISE so everything rolls back. Fingerprints are taken BEFORE the migration body by the rehearsal wrapper
-- (pg_temp.fp_before). Throwaway __TEST_ organisation for the rule tests.
do $t$
declare
  v_org uuid; v_master uuid; v_c uuid; v_c2 uuid; v_n integer; v_m customer_members; r jsonb;
begin
  -- AC1 backfill: no customer is left without a member row
  select count(*) into v_n from customers c where not exists (select 1 from customer_members m where m.customer_id = c.id);
  perform pg_temp.chk('AC1 every customer now has a member row', v_n = 0, v_n::text);
  perform pg_temp.chk('AC1 backfilled = the customers that had none (' || (select n from pg_temp.fp_before where k = 'no_members') || ')',
    (select count(*) from customer_members where created_at = now() and is_primary)::text = (select n from pg_temp.fp_before where k = 'no_members'));

  -- AC2 each backfilled primary mirrors its customer
  select count(*) into v_n from customer_members m join customers c on c.id = m.customer_id
   where m.created_at = now() and m.is_primary
     and (m.name is distinct from c.name or m.mobile is distinct from coalesce(c.mobile, '') or m.profession is distinct from c.profession
          or m.org_id is distinct from c.org_id or m.moved_out_at is not null);
  perform pg_temp.chk('AC2 backfilled primary = customer name/mobile/profession/org, active', v_n = 0, v_n::text);
  select count(*) into v_n from customer_members m join customers c on c.id = m.customer_id
   where m.created_at = now() and m.email is distinct from c.email
     and c.email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$';
  perform pg_temp.chk('AC2 valid customer emails copied (invalid ones left blank, member email check)', v_n = 0, v_n::text);

  -- AC3 nothing else changed
  perform pg_temp.chk('AC3 customers rows unchanged (name/mobile/email/profession/updated_at fingerprint)',
    (select md5(coalesce(string_agg(id::text || name || coalesce(mobile, '') || coalesce(email, '') || coalesce(profession, '') || updated_at::text, ',' order by id), '')) from customers)
      = (select n from pg_temp.fp_before where k = 'customers'));
  perform pg_temp.chk('AC3 pre-existing member rows unchanged',
    (select md5(coalesce(string_agg(id::text || name || mobile || is_primary::text || updated_at::text, ',' order by id), '')) from customer_members where created_at <> now())
      = (select n from pg_temp.fp_before where k = 'members'));
  perform pg_temp.chk('AC3 the 72 member-but-no-primary customers are not touched (still no active primary)',
    (select count(*) from customers c where exists (select 1 from customer_members m where m.customer_id = c.id)
       and not exists (select 1 from customer_members p where p.customer_id = c.id and p.is_primary and p.moved_out_at is null))::text
      = (select n from pg_temp.fp_before where k = 'no_primary_with_members'));

  -- AC4 the rule: a customer created without members gets its primary at commit (latest values)
  insert into organizations (name) values ('__TEST_primary_member') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ pm first', '5550700001') returning id into v_c;
  update customers set name = '__TEST_ pm renamed' where id = v_c;
  set constraints zz_ensure_primary_member immediate;
  select * into v_m from customer_members where customer_id = v_c;
  perform pg_temp.chk('AC4 customer created with no member -> one primary member at commit, with the latest name',
    (select count(*) from customer_members where customer_id = v_c) = 1 and v_m.is_primary and v_m.name = '__TEST_ pm renamed' and v_m.mobile = '5550700001');
  set constraints zz_ensure_primary_member deferred;

  -- AC5 create_customer_with_details (members in the same transaction) -> no extra member
  v_master := pg_temp.mkuser('master', v_org);
  perform pg_temp.as_user(v_master);
  v_c2 := public.create_customer_with_details(v_org, null, 'walk_in',
    jsonb_build_array(jsonb_build_object('name', '__TEST_ pm a', 'mobile', '9876500001', 'is_primary', true),
                      jsonb_build_object('name', '__TEST_ pm b', 'mobile', '9876500002', 'is_primary', false)),
    '{}'::jsonb);
  perform pg_temp.as_pg();
  set constraints zz_ensure_primary_member immediate;
  perform pg_temp.chk('AC5 create_customer_with_details: still exactly 2 members, 1 primary (rule skipped)',
    (select count(*) = 2 and count(*) filter (where is_primary) = 1 from customer_members where customer_id = v_c2));
  set constraints zz_ensure_primary_member deferred;

  perform pg_temp.chk('rule function not callable by anon/authenticated',
    not has_function_privilege('anon', 'public._ensure_customer_primary_member()', 'execute')
    and not has_function_privilege('authenticated', 'public._ensure_customer_primary_member()', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
