-- Audit 2026-12-01, item 12 (build-docs/features/audit-small-fixes.md) — two small database fixes.

-- 1. leads_insert_own_technician checked owner_id = the calling technician and status = 'new', but not org_id, so a
--    technician could insert a lead into another organisation. Same check otherwise.
drop policy if exists leads_insert_own_technician on public.leads;
create policy leads_insert_own_technician on public.leads
  for insert with check (
    org_id = (select public.current_org_id())
    and owner_id = (select public.current_technician_id())
    and status = 'new'::public.lead_status
  );

-- 2. Mojibake: an em dash saved through a wrong encoding shows as "â€”" in staff notifications and error messages
--    (create_sale x3, _auto_assign_ticket_internal x2 on 2026-12-01). Each affected function is re-created from its OWN
--    live definition with only those character sequences replaced, so nothing else in the body can change and grants
--    are kept (CREATE OR REPLACE). Harmless no-op when nothing matches.
do $fix$
declare r record;
begin
  for r in
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f' and p.prosrc ~ 'â€[”“™]'
  loop
    execute replace(replace(replace(pg_get_functiondef(r.oid), 'â€”', '—'), 'â€“', '–'), 'â€™', '’');
  end loop;
end
$fix$;
