-- ROLLBACK for 20270125150000: technicians may again write any time and delete their own rows (the audit gap returns).
-- Drops the flag columns too (flag history is lost; export it first if needed).
drop trigger if exists aa_guard_attendance_times on public.attendance;
drop function if exists public._guard_attendance_times();
drop policy if exists attendance_select_own_technician on public.attendance;
drop policy if exists attendance_insert_own_technician on public.attendance;
drop policy if exists attendance_update_own_technician on public.attendance;
create policy attendance_write_own_technician on public.attendance
  for all using ((technician_id = current_technician_id()) and current_technician_is_active())
  with check ((technician_id = current_technician_id()) and current_technician_is_active());
alter table public.attendance drop column if exists time_flagged, drop column if exists time_flag_reason;
