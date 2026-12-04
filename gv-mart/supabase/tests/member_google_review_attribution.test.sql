-- Rolled-back test for 20270205100000_member_google_review_attribution.sql (acceptance criteria 2-4 of
-- build-docs/features/sale-review-member.md). The runner concatenates the migration in front of this block in
-- ONE transaction; this block ends in RAISE EXCEPTION, so nothing is committed regardless of pass/fail.
-- Rows are only written into a throwaway __TEST_ organisation.
do $t$
declare
  res text := '';
  v_staff uuid := (select id from public.profiles order by created_at limit 1);
  v_org uuid;
  v_cust uuid;
  v_other_cust uuid;
  v_member uuid;
  v_inv uuid;
  v_other_inv uuid;
  r record;
  v_raised boolean;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);

  insert into organizations(name) values ('__TEST_review_attr_org') returning id into v_org;
  insert into customers(org_id, name, mobile) values (v_org, '__TEST_cust', '9000000801') returning id into v_cust;
  insert into customers(org_id, name, mobile) values (v_org, '__TEST_other', '9000000802') returning id into v_other_cust;
  insert into customer_members(org_id, customer_id, name, mobile) values (v_org, v_cust, '__TEST_member', '9000000803') returning id into v_member;
  insert into invoices(org_id, customer_id, type) values (v_org, v_cust, 'product') returning id into v_inv;
  insert into invoices(org_id, customer_id, type) values (v_org, v_other_cust, 'product') returning id into v_other_inv;

  -- AC2: logged at New Sale -> stars + staff + invoice
  update customer_members set google_review_stars = 5, google_review_invoice_id = v_inv where id = v_member;
  select * into r from customer_members where id = v_member;
  res := res || E'\n' || case when r.google_review_stars = 5 and r.google_review_logged_by = v_staff
      and r.google_review_invoice_id = v_inv and r.google_review_logged_at is not null
    then 'ok   AC2 sale log saves stars, logged_by = caller, invoice' else 'FAIL AC2 ' || row_to_json(r)::text end;

  -- unrelated edit can't rewrite attribution
  update customer_members set name = '__TEST_member2', google_review_logged_by = null where id = v_member;
  select * into r from customer_members where id = v_member;
  res := res || E'\n' || case when r.google_review_logged_by = v_staff and r.google_review_invoice_id = v_inv
    then 'ok   E1 logged_by not editable on its own' else 'FAIL E1' end;

  -- AC3: re-log from Customer Detail (stars only) -> invoice cleared, staff set
  update customer_members set google_review_stars = 4 where id = v_member;
  select * into r from customer_members where id = v_member;
  res := res || E'\n' || case when r.google_review_stars = 4 and r.google_review_invoice_id is null and r.google_review_logged_by = v_staff
    then 'ok   AC3 Customer Detail re-log clears invoice, keeps staff' else 'FAIL AC3' end;

  -- same stars, new sale -> invoice kept
  update customer_members set google_review_stars = 4, google_review_invoice_id = v_inv where id = v_member;
  select * into r from customer_members where id = v_member;
  res := res || E'\n' || case when r.google_review_invoice_id = v_inv
    then 'ok   E2 same stars on a new sale keeps the invoice link' else 'FAIL E2' end;

  -- AC4: another customer's invoice is rejected
  v_raised := false;
  begin
    update customer_members set google_review_stars = 3, google_review_invoice_id = v_other_inv where id = v_member;
  exception when check_violation then v_raised := true;
  end;
  res := res || E'\n' || case when v_raised then 'ok   AC4 other customer''s invoice rejected' else 'FAIL AC4' end;

  -- insert can't fake attribution
  insert into customer_members(org_id, customer_id, name, mobile, google_review_stars, google_review_logged_by)
  values (v_org, v_cust, '__TEST_member3', '9000000804', 5, gen_random_uuid()) returning * into r;
  res := res || E'\n' || case when r.google_review_logged_by = v_staff
    then 'ok   E3 insert attribution comes from auth.uid()' else 'FAIL E3' end;

  -- clearing a review clears attribution
  update customer_members set google_review_stars = null where id = v_member;
  select * into r from customer_members where id = v_member;
  res := res || E'\n' || case when r.google_review_logged_by is null and r.google_review_invoice_id is null
    then 'ok   E4 clearing stars clears attribution' else 'FAIL E4' end;

  res := res || E'\n' || case when not has_function_privilege('anon', 'public.customer_members_review_attribution()', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.customer_members_review_attribution()', 'EXECUTE')
    then 'ok   G1 trigger function not executable by anon/authenticated' else 'FAIL G1' end;

  raise exception E'RESULTS:%', res;
end
$t$;
