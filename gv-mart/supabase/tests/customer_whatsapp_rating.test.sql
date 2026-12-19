-- DB test for 20270221100000_customer_whatsapp_rating (build-docs/features/customer-whatsapp-rating.md).
-- Rehearsal only: BEGIN; the migration; this file; ends in RAISE, so everything rolls back.
create temp table res (n serial, line text);
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
do $t$
declare
  v_org uuid; v_tp uuid := gen_random_uuid(); v_tech uuid; v_c uuid; v_addr uuid; v_tk uuid;
  v_visit uuid; v_visit2 uuid; v_open_visit uuid;
  h_ok text := repeat('a', 64); h_low text := repeat('b', 64); h_exp text := repeat('c', 64); h_open text := repeat('d', 64);
  v_res jsonb; v_err text; n int; v_real_notes int;
begin
  insert into organizations (name) values ('__TEST_customer_wa_rating') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set review_link_min_stars = 5, google_review_url = 'https://g.page/r/test/review' where org_id = v_org;
  insert into auth.users (id, email) values (v_tp, '__test_' || v_tp || '@example.invalid');
  insert into profiles (id, org_id, full_name, role) values (v_tp, v_org, 'Ravi Kumar', 'technician');
  insert into technicians (org_id, profile_id) values (v_org, v_tp) returning id into v_tech;
  insert into customers (org_id, name) values (v_org, 'Meena Raj') returning id into v_c;
  insert into addresses (org_id, customer_id, lat, lng) values (v_org, v_c, 13.0, 80.2) returning id into v_addr;
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'completed', 'RO', 'No water flow') returning id into v_tk;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end)
    values (v_org, v_tk, v_tech, now() - interval '2 hours', now() - interval '1 hour') returning id into v_visit;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end)
    values (v_org, v_tk, v_tech, now() - interval '5 hours', now() - interval '4 hours') returning id into v_visit2;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start)
    values (v_org, v_tk, v_tech, now() - interval '10 minutes') returning id into v_open_visit;
  insert into rating_links (org_id, visit_id, token_hash, expires_at) values
    (v_org, v_visit, h_ok, now() + interval '14 days'),
    (v_org, v_visit2, h_low, now() + interval '14 days'),
    (v_org, v_open_visit, h_open, now() + interval '14 days');
  select count(*) into v_real_notes from notifications where org_id <> v_org;

  -- AC7 nobody but service_role can touch the table or the functions
  perform pg_temp.chk('AC7 RLS is on for rating_links', (select relrowsecurity from pg_class where oid = 'public.rating_links'::regclass));
  perform pg_temp.chk('AC7 anon has no table privilege', not has_table_privilege('anon', 'public.rating_links', 'select,insert,update,delete'));
  perform pg_temp.chk('AC7 authenticated has no table privilege', not has_table_privilege('authenticated', 'public.rating_links', 'select,insert,update,delete'));
  perform pg_temp.chk('AC7 anon cannot EXECUTE any new function',
    not has_function_privilege('anon', 'public.get_rating_link_view(text)', 'execute')
    and not has_function_privilege('anon', 'public.submit_rating_via_link(text, integer, text)', 'execute')
    and not has_function_privilege('anon', 'public.mark_rating_link_google_opened(text)', 'execute'));
  perform pg_temp.chk('AC7 authenticated cannot EXECUTE any new function',
    not has_function_privilege('authenticated', 'public.get_rating_link_view(text)', 'execute')
    and not has_function_privilege('authenticated', 'public.submit_rating_via_link(text, integer, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.mark_rating_link_google_opened(text)', 'execute'));
  perform pg_temp.chk('AC7 service_role can EXECUTE submit', has_function_privilege('service_role', 'public.submit_rating_via_link(text, integer, text)', 'execute'));
  begin insert into rating_links (org_id, visit_id, token_hash, expires_at) values (v_org, v_visit, 'raw-token', now()); v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC7 a raw (unhashed) token is refused by the check', v_err like '%token_hash%' or v_err like '%check%', v_err);

  -- view: open link shows first names + complaint only
  v_res := get_rating_link_view(h_ok);
  perform pg_temp.chk('AC3 open link view', v_res->>'status' = 'open' and v_res->>'customer_name' = 'Meena'
    and v_res->>'technician_name' = 'Ravi' and v_res->>'complaint' = 'No water flow', v_res::text);
  perform pg_temp.chk('AC5 unknown token -> invalid', get_rating_link_view(repeat('e', 64))->>'status' = 'invalid');

  -- AC5 bad stars raise, nothing written
  begin perform submit_rating_via_link(h_ok, 0, null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 stars 0 refused', v_err like '%between 1 and 5%', v_err);
  begin perform submit_rating_via_link(h_ok, 6, null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 stars 6 refused', v_err like '%between 1 and 5%', v_err);
  begin perform submit_rating_via_link(h_ok, 5, repeat('x', 1001)); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 review over 1000 chars refused', v_err like '%1000%', v_err);
  perform pg_temp.chk('AC5 nothing written by refused calls', not exists (select 1 from ratings where visit_id = v_visit));

  -- AC3 + AC6: 5 stars -> ok, Google URL returned, credit set, link used, no low-rating note
  v_res := submit_rating_via_link(h_ok, 5, '  Very good  ');
  perform pg_temp.chk('AC3 5 stars -> ok with Google URL', v_res->>'status' = 'ok' and v_res->>'google_review_url' = 'https://g.page/r/test/review', v_res::text);
  perform pg_temp.chk('AC6 rating row has google_review_clicked = true and trimmed review',
    exists (select 1 from ratings where visit_id = v_visit and stars = 5 and google_review_clicked and review = 'Very good'));
  perform pg_temp.chk('AC3 link marked used', (select used_at is not null from rating_links where token_hash = h_ok));
  perform pg_temp.chk('AC4 no low_rating note for 5 stars', not exists (select 1 from notifications where org_id = v_org and type = 'low_rating'));

  -- AC5 second submit -> already_rated, still one row
  v_res := submit_rating_via_link(h_ok, 1, null);
  perform pg_temp.chk('AC5 second submit -> already_rated', v_res->>'status' = 'already_rated', v_res::text);
  perform pg_temp.chk('AC5 still exactly one rating, still 5 stars', (select count(*) = 1 and min(stars) = 5 from ratings where visit_id = v_visit));
  v_res := get_rating_link_view(h_ok);
  perform pg_temp.chk('AC3 rated view keeps the Google button for a 5', v_res->>'status' = 'rated' and v_res->>'google_review_url' is not null, v_res::text);

  -- Google tap is recorded once, first tap wins
  perform pg_temp.chk('AC3 google tap recorded', mark_rating_link_google_opened(h_ok));
  perform pg_temp.chk('AC3 google_opened_at set', (select google_opened_at is not null from rating_links where token_hash = h_ok));
  perform pg_temp.chk('AC3 tap on an unrated link is ignored', not mark_rating_link_google_opened(h_open));

  -- AC4: 4 stars with threshold 5 -> no Google URL, notes to operation_admin and master
  v_res := submit_rating_via_link(h_low, 4, null);
  perform pg_temp.chk('AC4 4 stars -> ok without Google URL', v_res->>'status' = 'ok' and v_res->>'google_review_url' is null, v_res::text);
  select count(*) into n from notifications where org_id = v_org and type = 'low_rating' and role in ('operation_admin', 'master');
  perform pg_temp.chk('AC4 low_rating note to operation_admin and master', n = 2, n::text);
  perform pg_temp.chk('AC4 rated view for a 4 has no Google URL', get_rating_link_view(h_low)->>'google_review_url' is null);
  perform pg_temp.chk('AC6 a low rating still credits the technician', exists (select 1 from ratings where visit_id = v_visit2 and google_review_clicked));

  -- not-completed visit -> refused, no row
  v_res := submit_rating_via_link(h_open, 5, null);
  perform pg_temp.chk('edge open (not finished) visit -> not_completed', v_res->>'status' = 'not_completed' and not exists (select 1 from ratings where visit_id = v_open_visit), v_res::text);

  -- AC5 expired link -> expired, no row
  update rating_links set token_hash = h_exp, expires_at = now() - interval '1 minute' where token_hash = h_open;
  update service_visits set timer_end = now() where id = v_open_visit;
  perform pg_temp.chk('AC5 expired link view', get_rating_link_view(h_exp)->>'status' = 'expired');
  perform pg_temp.chk('AC5 expired link submit refused', submit_rating_via_link(h_exp, 5, null)->>'status' = 'expired'
    and not exists (select 1 from ratings where visit_id = v_open_visit));

  perform pg_temp.chk('real organisations'' notifications untouched', (select count(*) from notifications where org_id <> v_org) = v_real_notes);
  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
