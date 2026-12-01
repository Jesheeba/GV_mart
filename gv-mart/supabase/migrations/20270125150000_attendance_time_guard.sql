-- Audit 2026-12-01, item 8 (build-docs/features/audit-attendance-integrity.md). Owner decision D3.
-- Technicians write their own attendance (online, or later from the offline queue) with times taken from the phone, and
-- _attendance_compute_status derives late / very_late from check_in_at. Nothing checked those times against the server
-- clock, and the FOR ALL policy also let a technician delete their own (late) row.
-- Now, for a technician writing their own row (operations corrections and system jobs are untouched):
--   * a time in the future (> 10 min ahead: phone clocks often run a few minutes fast, and a fast clock never helps
--     anyone avoid a late mark), more than 12 h old, or on another day than the row's date is refused;
--   * a time more than 10 min away from the moment it reached the server is accepted (genuine offline use) but the row is
--     flagged (time_flagged + time_flag_reason) and the masters get an in-app notification;
--   * technicians can no longer delete attendance, and cannot clear a flag.

alter table public.attendance
  add column if not exists time_flagged boolean not null default false,
  add column if not exists time_flag_reason text;

create or replace function public._guard_attendance_times()
returns trigger
language plpgsql
security definer   -- inserts the masters' notification; the checks use auth.uid()-based helpers, unaffected
set search_path to 'public'
as $$
declare
  v_now timestamptz := now();
  v_reasons text[] := '{}';
  v_col text;
  v_label text;
  v_new timestamptz;
  v_old timestamptz;
  v_drift_min integer;
  v_was_flagged boolean := false;
begin
  -- only a technician writing their own row; ops staff, service_role jobs and definer RPCs pass untouched
  if public.current_technician_id() is null or public.is_ops_staff() or new.technician_id is distinct from public.current_technician_id() then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    v_was_flagged := old.time_flagged;
    if new.date is distinct from old.date or new.technician_id is distinct from old.technician_id or new.org_id is distinct from old.org_id then
      raise exception 'attendance: the day of an attendance record cannot be changed' using errcode = '42501';
    end if;
    new.time_flagged := old.time_flagged;          -- a technician cannot clear a flag
    new.time_flag_reason := old.time_flag_reason;
  else
    new.time_flagged := false;
    new.time_flag_reason := null;
  end if;

  foreach v_col in array array['check_in_at', 'lunch_start', 'lunch_end', 'check_out_at'] loop
    v_new := case v_col when 'check_in_at' then new.check_in_at when 'lunch_start' then new.lunch_start
                        when 'lunch_end' then new.lunch_end else new.check_out_at end;
    v_old := case when tg_op = 'INSERT' then null
                  else case v_col when 'check_in_at' then old.check_in_at when 'lunch_start' then old.lunch_start
                                  when 'lunch_end' then old.lunch_end else old.check_out_at end end;
    continue when v_new is null or v_new is not distinct from v_old;
    v_label := case v_col when 'check_in_at' then 'check-in' when 'lunch_start' then 'lunch start'
                          when 'lunch_end' then 'lunch end' else 'check-out' end;

    if v_new > v_now + interval '10 minutes' then
      raise exception 'attendance: % is in the future — check the phone''s date and time', v_label using errcode = '22023';
    end if;
    if v_new < v_now - interval '12 hours' then
      raise exception 'attendance: % is more than 12 hours old — ask the office to correct it', v_label using errcode = '22023';
    end if;
    if v_col = 'check_in_at' and (v_new at time zone 'Asia/Kolkata')::date <> new.date then
      raise exception 'attendance: the check-in time is not on the attendance day' using errcode = '22023';
    end if;
    v_drift_min := round(extract(epoch from (v_now - v_new)) / 60)::integer;
    if abs(v_drift_min) > 10 then
      new.time_flagged := true;
      v_reasons := v_reasons || format('%s %s min before it reached the server', v_label, v_drift_min);
    end if;
  end loop;

  if cardinality(v_reasons) > 0 then
    new.time_flag_reason := concat_ws('; ', nullif(new.time_flag_reason, ''), array_to_string(v_reasons, '; '));
    if not v_was_flagged then
      insert into public.notifications (org_id, role, type, title, body, ref_id)
      values (new.org_id, 'master', 'attendance_time_flag', 'Attendance time to check',
              format('%s: %s', coalesce((select p.full_name from public.technicians t join public.profiles p on p.id = t.profile_id
                                         where t.id = new.technician_id), 'Technician'), array_to_string(v_reasons, '; ')),
              new.id);
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public._guard_attendance_times() from public, anon, authenticated;

drop trigger if exists aa_guard_attendance_times on public.attendance;
-- "aa_" sorts before attendance_compute_status, so a refused time never gets a status computed
create trigger aa_guard_attendance_times
  before insert or update on public.attendance
  for each row execute function public._guard_attendance_times();

-- technicians: read / insert / update their own rows, never delete (was one FOR ALL policy)
drop policy if exists attendance_write_own_technician on public.attendance;
create policy attendance_select_own_technician on public.attendance
  for select using (technician_id = public.current_technician_id() and public.current_technician_is_active());
create policy attendance_insert_own_technician on public.attendance
  for insert with check (technician_id = public.current_technician_id() and public.current_technician_is_active());
create policy attendance_update_own_technician on public.attendance
  for update using (technician_id = public.current_technician_id() and public.current_technician_is_active())
  with check (technician_id = public.current_technician_id() and public.current_technician_is_active());
