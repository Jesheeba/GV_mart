-- F5 data step. Apply ONLY after 20270128110000_assignment_fixes.sql is live, and only on the owner's "go apply".
-- Un-assigns the 9 not-started visits that were bound months ahead (warranty x8, rental x1; Karthik e4b0986f, ranjan cee294f0;
-- read 2026-12-02). The daily 06:30 run re-binds each one 7 days before its date. Guarded: refuses unless all 9 rows are
-- still scheduled, assigned, beyond the window and without any visit, so drift changes nothing.
do $d$
declare
  v_ids uuid[] := array[
    'b542bb2e-e0ca-4423-bc8e-08a7ebe91177', '5980cbe1-ebd1-43d7-846f-6cb5de0625c9', 'ef1602bc-b980-4b42-89e3-d03e0ed35bfc',
    'a9c87bcd-0e51-4e79-9838-b34b63708d03', '924df31e-2075-4113-9681-524071d2650d', 'd5179898-d3a5-47f5-85bf-ab9abb66d316',
    '693695f0-ea91-4e77-9598-82c6751f32d0', '2e3f25c3-1e2a-412a-8e9a-7406e6524419', '60e9dd3b-0344-4c3c-a71f-1506e3d8204b']::uuid[];
  v_n integer;
begin
  select count(*) into v_n
  from public.appointments a join public.settings s on s.org_id = a.org_id
  where a.id = any (v_ids) and a.status = 'scheduled' and a.technician_id is not null
    and (a.scheduled_at at time zone 'Asia/Kolkata')::date > (now() at time zone 'Asia/Kolkata')::date + coalesce(s.amc_assign_window_days, 7)
    and not exists (select 1 from public.service_visits v where v.ticket_id = a.ticket_id);
  if v_n <> 9 then
    raise exception 'assignment fixes data step: expected 9 matching appointments, found % - nothing changed', v_n;
  end if;
  update public.service_tickets st set status = 'open', assigned_at = null
    from public.appointments a where a.id = any (v_ids) and st.id = a.ticket_id and st.status = 'assigned';
  update public.appointments set technician_id = null where id = any (v_ids);
end $d$;
