-- DB test for 20270125170000_drop_campaigns_table. Rehearsal only (migration + this file, ends in RAISE, rolls back).
create temp table res (n serial, line text);
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
do $t$
begin
  perform pg_temp.chk('AC1 campaigns table is gone', to_regclass('public.campaigns') is null);
  perform pg_temp.chk('AC1 its policies went with it', not exists (select 1 from pg_policies where tablename = 'campaigns'));
  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
