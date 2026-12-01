-- Rolled-back DB tests for 20270111100000_rework_integrity_guards.sql (security review F2 + F4).
-- Needs 20270102100000/100100/100200 live. The runner puts the migration in front of this file in ONE
-- transaction; this file ends in RAISE so everything rolls back. Throwaway __TEST_ org only.
create temp table res (n serial, line text);
grant all on res to public;
grant usage on sequence res_n_seq to public;
do $g$ begin execute format('alter default privileges in schema %s grant execute on functions to public', pg_my_temp_schema()::regnamespace); end $g$;
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
create function pg_temp.mkuser(p_role text, p_org uuid) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '__t_' || p_role || '_' || v || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
  insert into public.profiles (id, org_id, full_name, role, is_active) values (v, p_org, '__TEST_ ' || p_role, p_role::public.user_role, true)
    on conflict (id) do update set role = excluded.role, is_active = true, org_id = excluded.org_id;
  return v;
end $f$;
create function pg_temp.as_user(p_uid uuid) returns void language plpgsql as $f$
begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $f$;
create function pg_temp.as_pg() returns void language plpgsql as $f$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $f$;
-- Runs p_sql as p_uid; returns the error message, or '' when it succeeded.
create function pg_temp.try_as(p_uid uuid, p_sql text) returns text language plpgsql as $f$
begin
  perform pg_temp.as_user(p_uid);
  begin
    execute p_sql;
  exception when others then
    perform pg_temp.as_pg();
    return sqlerrm;
  end;
  perform pg_temp.as_pg();
  return '';
end $f$;
-- A completed original job: ticket + finished visit by p_tech + invoice created by that technician.
create function pg_temp.mkdone(p_org uuid, p_cust uuid, p_prod uuid, p_brand uuid, p_model uuid, p_tech uuid, p_tech_user uuid, p_label text)
returns uuid language plpgsql as $f$
declare v_tk uuid; v_vis uuid;
begin
  insert into public.service_tickets (org_id, customer_id, product_id, brand_id, model_id, type, name_of_complaint)
    values (p_org, p_cust, p_prod, p_brand, p_model, 'paid', '__TEST_ ' || p_label) returning id into v_tk;
  insert into public.service_visits (org_id, ticket_id, technician_id, timer_start, timer_end)
    values (p_org, v_tk, p_tech, now() - interval '2 hours', now() - interval '1 hour') returning id into v_vis;
  perform pg_temp.as_user(p_tech_user);
  perform public.create_service_invoice(p_org, v_vis, 300, 0, '[]'::jsonb, 'cash'::payment_method, null, null, true);
  perform pg_temp.as_pg();
  return v_tk;
end $f$;

do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_sales uuid; v_tp1 uuid; v_tp2 uuid; v_tech1 uuid; v_tech2 uuid;
  v_c0 uuid; v_c1 uuid; v_brand uuid; v_model uuid; v_prod uuid;
  v_t0 uuid; v_r0 uuid; v_rinv uuid; v_v0 uuid; v_rv uuid; v_open uuid; v_ov uuid;
  v_res jsonb; v_err text; v_today date := (now() at time zone 'Asia/Kolkata')::date;
  fp_before text; fp_after text;
begin
  select md5(coalesce(string_agg(id::text || status::text, ',' order by id), '')) into fp_before
    from public.service_tickets where org_id not in (select id from public.organizations where name like '\_\_TEST\_%' escape '\');

  insert into public.organizations (name) values ('__TEST_rework_integrity') returning id into v_org;
  insert into public.settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_tp1 := pg_temp.mkuser('technician', v_org);
  v_tp2 := pg_temp.mkuser('technician', v_org);
  insert into public.technicians (org_id, profile_id, is_active) values (v_org, v_tp1, true) returning id into v_tech1;
  insert into public.technicians (org_id, profile_id, is_active) values (v_org, v_tp2, true) returning id into v_tech2;
  insert into public.customers (org_id, name, mobile) values (v_org, '__TEST_ C0', '9500000071') returning id into v_c0;
  insert into public.customers (org_id, name, mobile) values (v_org, '__TEST_ C1', '9500000072') returning id into v_c1;
  insert into public.brands (org_id, name, category) values (v_org, '__TEST_ Brand', 'ro') returning id into v_brand;
  insert into public.models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ Model') returning id into v_model;
  insert into public.products (org_id, brand_id, model_id, name, category, price) values (v_org, v_brand, v_model, '__TEST_ RO', 'ro', 10000) returning id into v_prod;

  -- a completed original, then a completed FREE rework of it (real flow)
  v_t0 := pg_temp.mkdone(v_org, v_c0, v_prod, v_brand, v_model, v_tech1, v_tp1, 't0');
  select id into v_v0 from public.service_visits where ticket_id = v_t0;
  perform pg_temp.as_user(v_ops);
  v_res := public.mark_ticket_rework(v_t0, 'Leak came back', v_today);
  perform pg_temp.as_pg();
  v_r0 := (v_res ->> 'rework_ticket_id')::uuid;
  insert into public.service_visits (org_id, ticket_id, technician_id, timer_start, timer_end)
    values (v_org, v_r0, v_tech1, now() - interval '40 minutes', now() - interval '5 minutes') returning id into v_rv;
  perform pg_temp.as_user(v_tp1);
  perform public.create_service_invoice(v_org, v_rv, 0, 0, '[]'::jsonb, 'cash'::payment_method, null, null, false);
  perform pg_temp.as_pg();
  select invoice_id into v_rinv from public.service_tickets where id = v_r0;
  perform pg_temp.chk('fixture: completed free rework counted', public.technician_rework_count(v_org, v_tech1, v_today) = 1
    and (select status from public.service_tickets where id = v_r0) = 'completed');

  -- F2: ops / sales cannot drop a completed rework out of the count
  v_err := pg_temp.try_as(v_ops, format('update public.service_tickets set status = %L where id = %L', 'cancelled', v_r0));
  perform pg_temp.chk('F2 ops cannot cancel a completed rework directly', v_err like '%cannot change status, invoice or customer%', v_err);
  v_err := pg_temp.try_as(v_ops, format('update public.service_tickets set invoice_id = null where id = %L', v_r0));
  perform pg_temp.chk('F2 ops cannot detach the invoice', v_err like '%cannot change status, invoice or customer%', v_err);
  v_err := pg_temp.try_as(v_ops, format('update public.service_tickets set customer_id = %L where id = %L', v_c1, v_r0));
  perform pg_temp.chk('F2 ops cannot move it to another customer', v_err like '%cannot change status, invoice or customer%', v_err);
  v_err := pg_temp.try_as(v_ops, format('delete from public.service_tickets where id = %L', v_r0));
  perform pg_temp.chk('F2 ops cannot delete a completed rework', v_err like '%cannot be deleted%', v_err);
  v_err := pg_temp.try_as(v_sales, format('update public.invoices set created_at = now() - interval %L where id = %L', '40 days', v_rinv));
  perform pg_temp.chk('F2 sales cannot re-date the rework invoice', v_err like '%cannot be re-dated%' or v_err like '%permission denied%', v_err);
  v_err := pg_temp.try_as(v_sales, format('delete from public.invoices where id = %L', v_rinv));
  perform pg_temp.chk('F2 sales cannot delete the rework invoice', v_err like '%cannot be deleted here%' or v_err like '%permission denied%', v_err);
  v_err := pg_temp.try_as(v_ops, format('delete from public.invoices where id = %L', v_rinv));
  -- operation_admin has no DELETE policy on invoices: RLS filters the row out (0 rows, no error), so prove it still exists.
  perform pg_temp.chk('F2 ops cannot delete the rework invoice', v_err like '%cannot be deleted here%' or v_err like '%permission denied%'
    or (v_err = '' and exists (select 1 from public.invoices where id = v_rinv)), coalesce(nullif(v_err, ''), 'blocked by RLS, invoice still there'));
  perform pg_temp.chk('F2 rework still counted after all attempts', public.technician_rework_count(v_org, v_tech1, v_today) = 1);

  -- still allowed: ordinary edits
  v_err := pg_temp.try_as(v_ops, format('update public.service_tickets set nature_of_complaint = %L where id = %L', 'note edit', v_r0));
  perform pg_temp.chk('allowed: ops edits other fields of a completed rework', v_err = '', v_err);
  v_err := pg_temp.try_as(v_ops, format('update public.service_tickets set customer_id = %L where id = %L', v_c1, v_t0));
  perform pg_temp.chk('allowed: a non-rework completed ticket keeps the old rules', v_err = '', v_err);
  update public.service_tickets set customer_id = v_c0 where id = v_t0;

  -- F4: finished visits are frozen for direct API writes
  v_err := pg_temp.try_as(v_tp1, format('update public.service_visits set timer_end = null where id = %L', v_v0));
  perform pg_temp.chk('F4 technician cannot clear a finished visit end time', v_err like '%finished visit%', v_err);
  v_err := pg_temp.try_as(v_tp1, format('update public.service_visits set timer_end = timer_end - interval %L where id = %L', '2 hours', v_v0));
  perform pg_temp.chk('F4 technician cannot move a finished visit end time', v_err like '%finished visit%', v_err);
  v_err := pg_temp.try_as(v_tp1, format('update public.service_visits set timer_start = timer_start - interval %L where id = %L', '1 hour', v_v0));
  perform pg_temp.chk('F4 technician cannot move a finished visit start time', v_err like '%finished visit%', v_err);
  v_err := pg_temp.try_as(v_tp1, format('update public.service_visits set technician_id = %L where id = %L', v_tech2, v_v0));
  perform pg_temp.chk('F4 technician cannot hand a finished visit to a colleague', v_err like '%finished visit%' or v_err like '%row-level security%', v_err);
  v_err := pg_temp.try_as(v_tp1, format('delete from public.service_visits where id = %L', v_v0));
  perform pg_temp.chk('F4 technician cannot delete a finished visit', v_err like '%finished visit cannot be deleted%', v_err);
  v_err := pg_temp.try_as(v_ops, format('update public.service_visits set timer_end = null where id = %L', v_v0));
  perform pg_temp.chk('F4 ops cannot edit finished visit times directly either', v_err like '%finished visit%' or v_err like '%row-level security%' or v_err like '%permission denied%', v_err);
  perform pg_temp.chk('F4 visit unchanged after all attempts', exists (select 1 from public.service_visits where id = v_v0 and timer_end is not null and technician_id = v_tech1));

  -- still allowed: photo replay + identical replay on a finished visit; normal edits on an open visit
  v_err := pg_temp.try_as(v_tp1, format('update public.service_visits set after_image_url = %L where id = %L', 'data:image/png;base64,AAAA', v_v0));
  perform pg_temp.chk('allowed: photo upload replay on a finished visit', v_err = '', v_err);
  v_err := pg_temp.try_as(v_tp1, format('update public.service_visits set timer_start = timer_start, timer_end = timer_end where id = %L', v_v0));
  perform pg_temp.chk('allowed: identical replay (no field changes)', v_err = '', v_err);
  insert into public.service_tickets (org_id, customer_id, product_id, type, name_of_complaint) values (v_org, v_c1, v_prod, 'paid', '__TEST_ open') returning id into v_open;
  insert into public.service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_open, v_tech1, now() - interval '10 minutes') returning id into v_ov;
  v_err := pg_temp.try_as(v_tp1, format('update public.service_visits set notes = %L where id = %L', 'working', v_ov));
  perform pg_temp.chk('allowed: technician edits an open visit', v_err = '', v_err);
  v_err := pg_temp.try_as(v_tp1, format('update public.service_visits set timer_end = now() where id = %L', v_ov));
  perform pg_temp.chk('F4 a visit is finished only by completing it (no direct end time)', v_err like '%finished only by completing%', v_err);

  -- definer path unchanged: completing the open job still works
  perform pg_temp.as_user(v_tp1);
  v_res := public.create_service_invoice(v_org, v_ov, 100, 0, '[]'::jsonb, 'cash'::payment_method, null, null, true);
  perform pg_temp.as_pg();
  perform pg_temp.chk('allowed: normal completion through the app still works', (select status from public.service_tickets where id = v_open) = 'completed', v_res::text);

  perform pg_temp.chk('guard functions not executable by anon/authenticated',
    not has_function_privilege('anon', 'public._trg_service_visits_finished_guard()', 'execute')
    and not has_function_privilege('authenticated', 'public._trg_invoices_rework_guard()', 'execute')
    and not has_function_privilege('authenticated', 'public._trg_service_tickets_rework_delete_guard()', 'execute'));

  select md5(coalesce(string_agg(id::text || status::text, ',' order by id), '')) into fp_after
    from public.service_tickets where org_id not in (select id from public.organizations where name like '\_\_TEST\_%' escape '\');
  perform pg_temp.chk('real tickets unchanged', fp_before = fp_after);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r.line, E'\n' order by r.n) from pg_temp.res r);
end $t$;
