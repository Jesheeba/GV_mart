-- DB tests for 20270126100000. Run after the shared helpers + pg_temp.fp_before (old lead-trigger def + acl), then the
-- migration body, in ONE request; ends in RAISE (rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_sales uuid; v_c uuid; v_err text;
begin
  insert into organizations (name) values ('__TEST_outstanding_guard') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set min_outstanding_balance = 50, min_outstanding_days = 3, default_accounts_owner_id = null where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ og c1', '5550900001') returning id into v_c;
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, payment_method, payment_status, amount_paid)
  values (v_org, v_c, 'spare', 900, 0, 0, 900, 'cash', 'due', 0);
  update invoices set created_at = now() - interval '10 days' where customer_id = v_c;

  -- AC1 the cron entry point (no signed-in user) now runs and creates the task
  begin
    perform public.sync_outstanding_tasks();
    v_err := 'no error';
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.chk('AC1 cron sync_outstanding_tasks() runs with no user (was: only master may create…)', v_err = 'no error', v_err);
  perform pg_temp.chk('AC1 it opened the customer-outstanding task for the overdue customer, assigned to the master',
    exists (select 1 from tasks where org_id = v_org and ref_type = 'customer_outstanding' and ref_id = v_c and status = 'open' and assignee_id = v_master));

  -- AC2 a non-master writing one directly (client session) is still refused
  perform pg_temp.as_user(v_sales);
  begin
    insert into tasks (org_id, assignee_id, title, ref_type, ref_id) values (v_org, v_sales, '__TEST_ x', 'customer_outstanding', gen_random_uuid());
    v_err := 'no error';
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 sales user inserting a customer-outstanding task directly -> refused', v_err like '%only master may create%', v_err);

  -- AC3 a master can still do it directly
  perform pg_temp.as_user(v_master);
  begin
    insert into tasks (org_id, assignee_id, title, ref_type, ref_id) values (v_org, v_master, '__TEST_ y', 'customer_outstanding', gen_random_uuid());
    v_err := 'no error';
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 master inserting one directly -> allowed', v_err = 'no error', v_err);

  -- AC4 lead notification: the broken character is now an em dash, nothing else in the function changed, grants kept
  perform pg_temp.chk('AC4 _trg_lead_auto_assign_after has no U+FFFD left',
    position(U&'\FFFD' in pg_get_functiondef('public._trg_lead_auto_assign_after()'::regprocedure)) = 0);
  perform pg_temp.chk('AC4 only that character changed (body identical once dashes are normalised)',
    replace(pg_get_functiondef('public._trg_lead_auto_assign_after()'::regprocedure), U&'\2014', U&'\FFFD')
      = replace((select n from pg_temp.fp_before where k = 'lead_def'), U&'\2014', U&'\FFFD'));
  perform pg_temp.chk('AC4 lead trigger function grants unchanged',
    (select coalesce(proacl::text, '') from pg_proc where oid = 'public._trg_lead_auto_assign_after()'::regprocedure)
      = (select n from pg_temp.fp_before where k = 'lead_acl'));
  perform pg_temp.chk('guard fn still not callable by anon/authenticated',
    not has_function_privilege('anon', 'public._guard_customer_outstanding_task_ref()', 'execute')
    and not has_function_privilege('authenticated', 'public._guard_customer_outstanding_task_ref()', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
