-- DB tests for 20270125110000_wa_outbox_normalise_lifecycle_types (build-docs/features/audit-wa-dispatch-ref-types.md AC5, AC6).
-- Rehearsal only (migration + this file, one request, ends in RAISE, rolls back). Throwaway __TEST_ organisations.
create temp table res (n serial, line text);
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
create function pg_temp.put(p_org uuid, p_ref text, p_to text default '9400000999') returns text language plpgsql as $f$
declare v_status text;
begin
  insert into public.whatsapp_outbox (org_id, direction, to_mobile, milestone, template, payload, ref_type, ref_id, status)
  values (p_org, 'outbound', p_to, 'test', 'milestone.test', '{}'::jsonb, p_ref, gen_random_uuid(), 'sent')
  returning status into v_status;
  return v_status;
end $f$;

do $t$
declare v_on uuid; v_off uuid; v_nums uuid; t text; s text;
begin
  insert into organizations (name) values ('__TEST_wanorm_on') returning id into v_on;
  insert into organizations (name) values ('__TEST_wanorm_off') returning id into v_off;
  insert into organizations (name) values ('__TEST_wanorm_nums') returning id into v_nums;
  insert into settings (org_id, wa_dispatch_v2_enabled, wa_dispatch_v2_scope, wa_dispatch_v2_numbers)
    values (v_on, true, 'org', '{}'), (v_off, false, 'org', '{}'), (v_nums, true, 'numbers', array['9400000111'])
    on conflict (org_id) do update set wa_dispatch_v2_enabled = excluded.wa_dispatch_v2_enabled,
      wa_dispatch_v2_scope = excluded.wa_dispatch_v2_scope, wa_dispatch_v2_numbers = excluded.wa_dispatch_v2_numbers;

  -- AC5 v2 on (scope org): an optimistic 'sent' row of every dispatcher type becomes 'pending' (so v2 claims and sends it)
  foreach t in array array['service_ticket','service_visit','invoice','purchase_quote_request','lead','quotation','amc_contract','payment','purchase_order'] loop
    s := pg_temp.put(v_on, t);
    perform pg_temp.chk('AC5 v2 on: ' || t || ' row is normalised to pending', s = 'pending', s);
  end loop;
  -- AC6 v2 off: unchanged (legacy dispatcher convention), and unrelated types are never touched
  foreach t in array array['lead','payment','purchase_order'] loop
    s := pg_temp.put(v_off, t);
    perform pg_temp.chk('AC6 v2 off: ' || t || ' row stays sent', s = 'sent', s);
  end loop;
  -- AC6 per-number rollout (20261016330000) is kept: only listed recipients are normalised
  s := pg_temp.put(v_nums, 'lead', '9400000111');
  perform pg_temp.chk('AC6 v2 numbers scope: listed recipient lead row is pending', s = 'pending', s);
  s := pg_temp.put(v_nums, 'lead', '9400000222');
  perform pg_temp.chk('AC6 v2 numbers scope: unlisted recipient lead row stays sent (legacy owns it)', s = 'sent', s);
  s := pg_temp.put(v_on, 'staff_note');
  perform pg_temp.chk('AC6 v2 on: a type the dispatcher does not own stays sent', s = 'sent', s);
  perform pg_temp.chk('AC6 normaliser still not client-callable',
    not has_function_privilege('authenticated', 'public._trg_wa_outbox_pending_normalise()', 'execute')
    and not has_function_privilege('anon', 'public._trg_wa_outbox_pending_normalise()', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
