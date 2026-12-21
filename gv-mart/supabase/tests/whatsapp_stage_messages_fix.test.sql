-- DB tests for 20270226100000_whatsapp_stage_messages_fix. Run ONLY after the migration, in the same rolled-back request.
-- Ends in an unconditional RAISE, so everything rolls back. Throwaway __TEST_ organisation only (wa_dispatch_v2 off there,
-- so outbox rows stay 'sent' as written and nothing is dispatched).
create temp table res (n serial, line text);
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;

do $t$
declare
  v_org uuid; v_cust uuid; v_old_ticket uuid; v_inv uuid; n int;
begin
  -- ---------- shape ----------
  perform pg_temp.chk('invoices_milestone_notify is a DEFERRABLE INITIALLY DEFERRED constraint trigger',
    exists (select 1 from pg_trigger where tgrelid = 'public.invoices'::regclass and tgname = 'invoices_milestone_notify'
            and tgconstraint <> 0 and tgdeferrable and tginitdeferred));
  perform pg_temp.chk('exactly one invoice milestone trigger',
    (select count(*) from pg_trigger where tgrelid = 'public.invoices'::regclass and tgfoid = 'public._milestone_invoice_notify()'::regprocedure) = 1);
  perform pg_temp.chk('_milestone_invoice_notify: anon/authenticated cannot execute',
    not has_function_privilege('anon', 'public._milestone_invoice_notify()', 'execute')
    and not has_function_privilege('authenticated', 'public._milestone_invoice_notify()', 'execute'));
  perform pg_temp.chk('D2 real org: feedback_request maps to gvm_service_rating, keys customer_name + feedback_link',
    exists (select 1 from whatsapp_event_templates where org_id = 'b6822905-5557-4e43-a606-f26ecfd5a541' and event_key = 'feedback_request'
            and wasi_template_name = 'gvm_service_rating' and param_map ? 'customer_name' and param_map ? 'feedback_link'));
  perform pg_temp.chk('D2: no feedback_request row still points at gvm_customer_feedback',
    not exists (select 1 from whatsapp_event_templates where event_key = 'feedback_request' and wasi_template_name = 'gvm_customer_feedback'));

  -- ---------- fixtures ----------
  insert into organizations (name) values ('__TEST_wa_stage') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ wa stage', '5550400001') returning id into v_cust;

  -- AC1 product sale, no ticket: bill message queued at commit
  insert into invoices (org_id, customer_id, type, subtotal, total) values (v_org, v_cust, 'product', 1000, 1000) returning id into v_inv;
  perform pg_temp.chk('deferred: no message before commit', not exists (select 1 from whatsapp_outbox where ref_id = v_inv));
  set constraints public.invoices_milestone_notify immediate;
  set constraints public.invoices_milestone_notify deferred;
  perform pg_temp.chk('AC1 product sale: 1 milestone.invoice row', (select count(*) from whatsapp_outbox where ref_id = v_inv and template = 'milestone.invoice') = 1);

  -- AC2 spare sale (counter): message
  insert into invoices (org_id, customer_id, type, subtotal, total) values (v_org, v_cust, 'spare', 500, 500) returning id into v_inv;
  set constraints public.invoices_milestone_notify immediate;
  set constraints public.invoices_milestone_notify deferred;
  perform pg_temp.chk('AC2 spare sale: 1 row', (select count(*) from whatsapp_outbox where ref_id = v_inv) = 1);

  -- AC3 service bill: an EARLIER ticket is linked to the bill in the same transaction, after the insert (billing functions' order)
  insert into service_tickets (org_id, customer_id, name_of_complaint, created_at) values (v_org, v_cust, '__TEST_ leak', now() - interval '2 hours')
    returning id into v_old_ticket;
  insert into invoices (org_id, customer_id, type, subtotal, total) values (v_org, v_cust, 'spare', 800, 800) returning id into v_inv;
  update service_tickets set invoice_id = v_inv where id = v_old_ticket;
  set constraints public.invoices_milestone_notify immediate;
  set constraints public.invoices_milestone_notify deferred;
  perform pg_temp.chk('AC3 service bill (earlier ticket linked after insert): no bill message', not exists (select 1 from whatsapp_outbox where ref_id = v_inv));

  -- AC4 create_sale delivery/installation ticket made in the same transaction as the sale: message stays
  insert into invoices (org_id, customer_id, type, subtotal, total) values (v_org, v_cust, 'product', 9000, 9000) returning id into v_inv;
  insert into service_tickets (org_id, customer_id, name_of_complaint, invoice_id) values (v_org, v_cust, '__TEST_ install', v_inv);
  set constraints public.invoices_milestone_notify immediate;
  set constraints public.invoices_milestone_notify deferred;
  perform pg_temp.chk('AC4 sale with same-transaction installation ticket: still 1 bill message', (select count(*) from whatsapp_outbox where ref_id = v_inv) = 1);

  -- AC5 AMC and rent bills: no bill message
  insert into invoices (org_id, customer_id, type, subtotal, total) values (v_org, v_cust, 'amc', 2000, 2000) returning id into v_inv;
  set constraints public.invoices_milestone_notify immediate;
  set constraints public.invoices_milestone_notify deferred;
  perform pg_temp.chk('AC5 AMC bill: no bill message', not exists (select 1 from whatsapp_outbox where ref_id = v_inv));
  insert into invoices (org_id, customer_id, type, subtotal, total) values (v_org, v_cust, 'rent', 1000, 1000) returning id into v_inv;
  set constraints public.invoices_milestone_notify immediate;
  set constraints public.invoices_milestone_notify deferred;
  perform pg_temp.chk('AC5 rent bill: no bill message', not exists (select 1 from whatsapp_outbox where ref_id = v_inv));

  -- AC6 row shape unchanged for the legacy path
  select count(*) into n from whatsapp_outbox w join invoices i on i.id = w.ref_id
   where w.org_id = v_org and w.ref_type = 'invoice' and w.status = 'sent' and w.to_mobile = '5550400001' and w.milestone = 'invoice';
  perform pg_temp.chk('AC6 queued rows keep the old shape (ref_type invoice, milestone invoice, status sent for legacy/normaliser)', n = 3, n::text);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
