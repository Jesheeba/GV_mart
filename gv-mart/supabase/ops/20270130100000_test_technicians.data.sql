-- F6 data step. Apply ONLY after 20270130100000_test_technicians.sql is live, and only on the owner's "go apply".
-- Owner 2026-12-02: Aakash, V.A.Subash, P.Barathan are test technicians. Capacity 5 -> 480 so they can take test jobs.
-- Guarded: refuses unless exactly these 3 rows still match (id + name + capacity 5), so a re-run or drift changes nothing.
do $d$
declare v_n integer;
begin
  select count(*) into v_n
  from public.technicians t join public.profiles p on p.id = t.profile_id
  where (t.id, p.full_name) in (('48a3dc54-6af7-439a-aaa4-2e6b906c7fcf'::uuid, 'Aakash'),
                                ('9c15bf18-d47a-45ef-9eac-a6f68ff2c0dc'::uuid, 'V.A.Subash'),
                                ('fc5f3f33-fd66-4250-887c-a35982f40ff7'::uuid, 'P.Barathan'))
    and not t.is_test and t.daily_capacity_minutes = 5;
  if v_n <> 3 then
    raise exception 'test technician data step: expected 3 matching rows, found % - nothing changed', v_n;
  end if;
  update public.technicians set is_test = true, daily_capacity_minutes = 480
  where id in ('48a3dc54-6af7-439a-aaa4-2e6b906c7fcf', '9c15bf18-d47a-45ef-9eac-a6f68ff2c0dc', 'fc5f3f33-fd66-4250-887c-a35982f40ff7');
end $d$;
-- NOT included (office decision pending): ticket 96838702 / appointment dc7fdf74, held by Aakash for a customer not flagged test.
